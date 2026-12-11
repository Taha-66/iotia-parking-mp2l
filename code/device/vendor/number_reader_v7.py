"""V7 configurable fine-tuning of a plate-number CRNN and a visible-code classifier; run saved models locally."""
import argparse
import hashlib
import json
import math
import random
import re
import time
from datetime import datetime, timezone
from collections import Counter
from pathlib import Path

import torch
from PIL import Image, ImageOps
from torch import nn
from torch.utils.data import DataLoader, Dataset, WeightedRandomSampler
from torchvision import transforms
from torchvision.models import ResNet18_Weights, resnet18

ALPHABET = '0123456789:-'
HEIGHT, WIDTH = 64, 320
LAYOUTS = ['one_line', 'two_line', 'customs_columns', 'emblem_above', 'text_above', 'text_below']

class BatchProgress:
    """Expose activity during long epochs without changing the training schedule."""
    def __init__(self, output, phase, epoch, epochs, batches):
        self.output, self.phase = output, phase
        self.epoch, self.epochs, self.batches = epoch, epochs, batches
        self.started = time.monotonic()
        self.last_report = -float('inf')

    def __call__(self, batch, loss=None):
        now = time.monotonic()
        if batch not in (1, self.batches) and now - self.last_report < 20:
            return
        self.last_report = now
        elapsed = now - self.started
        remaining = elapsed / max(1, batch) * (self.batches - batch)
        state = {'phase': self.phase, 'epoch': self.epoch, 'epochs': self.epochs,
                 'batch': batch, 'batches': self.batches, 'elapsed_seconds': round(elapsed, 1),
                 'estimated_phase_remaining_seconds': round(remaining, 1),
                 'updated_utc': datetime.now(timezone.utc).isoformat()}
        if loss is not None: state['mean_loss'] = round(loss, 5)
        temporary = self.output / 'progress.tmp'
        temporary.write_text(json.dumps(state, indent=2) + '\n')
        temporary.replace(self.output / 'progress.json')
        detail = '' if loss is None else f' | loss {loss:.4f}'
        print(f"{self.phase} epoch {self.epoch}/{self.epochs} | batch {batch}/{self.batches}"
              f" | elapsed {elapsed:.0f}s | phase ETA {remaining:.0f}s{detail}", flush=True)

def normalize_layout(image, layout):
    """Unfold rows/columns into the canonical numeric reading order."""
    if layout not in LAYOUTS:
        raise ValueError('Unsupported plate layout: ' + layout)
    image = image.convert('RGB')
    if layout == 'one_line':
        return image
    w, h = image.size
    if layout == 'emblem_above':
        # Square Customs fleet plate: emblem above, numeric row below.
        return image.crop((0, h//2, w, h))
    if layout == 'text_above':
        # Police/Guard name occupies the upper third, digits the lower area.
        return image.crop((0, h//3, w, h))
    if layout == 'text_below':
        # DN motorcycle example: numeric row above the category marker.
        return image.crop((0, 0, w, h//2))
    if layout == 'two_line':
        # Series on lower row first, then vehicle number on upper row.
        boxes = [(0, h//2, w, h), (0, 0, w, h//2)]
    else:
        # Year top/bottom, office-serial, Customs marker top/bottom.
        left, right = round(w * .126), round(w * .874)
        boxes = [(0, 0, left, h//2), (0, h//2, left, h),
                 (left, 0, right, h), (right, 0, w, h//2), (right, h//2, w, h)]
    parts = [image.crop(box) for box in boxes]
    height = max(part.height for part in parts)
    parts = [part.resize((max(1, round(part.width * height / part.height)), height), Image.Resampling.BICUBIC) for part in parts]
    strip = Image.new('RGB', (sum(part.width for part in parts), height))
    offset = 0
    for part in parts:
        strip.paste(part, (offset, 0)); offset += part.width
    return strip

def parse_fields(code, text):
    if code == 'SOUS_DOUANE':
        match = re.fullmatch(r'([0-9]{2}):([0-9]{2})-([0-9]{5}):(76)', text)
        if not match:
            return None
        return dict(zip(['year', 'office', 'serial', 'customs_code'], match.groups()))
    if code == 'CUSTOMS_FLEET':
        if re.fullmatch(r'[0-9]+', text):
            return {'number': text}
        match = re.fullmatch(r'(76)-([0-9]+)', text)
        return dict(zip(['prefix', 'serial'], match.groups())) if match else None
    if code == 'تونس':
        match = re.fullmatch(r'([0-9]{1,3}):([0-9]{1,4})', text)
        return dict(zip(['series', 'number'], match.groups())) if match else None
    if code in ('CMD', 'CD', 'MD', 'PAT', 'CC', 'MC'):
        match = re.fullmatch(r'([0-9]+):([0-9]+)', text)
        return dict(zip(['mission_code', 'serial'], match.groups())) if match else None
    if code == 'MINISTERIAL':
        match = re.fullmatch(r'([0-9]+)-([0-9]+)', text)
        return dict(zip(['prefix', 'serial'], match.groups())) if match else None
    if code == 'TRIAL':
        match = re.fullmatch(r'([0-9]+):([0-9]{4})', text)
        return dict(zip(['number', 'year'], match.groups())) if match else None
    if code in ('MILITARY', 'POLICE', 'NATIONAL_GUARD', 'RS', 'IT', 'DN', 'TRACTOR', 'AGRICULTURAL_EQUIPMENT', 'TRAILER', 'CIVIL_PROTECTION', 'CONSTRUCTION'):
        return {'number': text} if re.fullmatch(r'[0-9]+', text) else None
    return {} if re.fullmatch(r'[0-9]+(?:[:-][0-9]+)*', text) else None

def encode(text):
    if not re.fullmatch(r'[0-9]+(?:[:-][0-9]+)*', text):
        raise ValueError('Invalid numeric target: ' + text)
    return torch.tensor([ALPHABET.index(c) + 1 for c in text], dtype=torch.long)

def decode(logits):
    """Greedy CTC decode: collapse repeats, with index zero as the blank."""
    probabilities = logits.detach().float().softmax(-1)
    scores, indices = probabilities.max(-1)
    decoded = []
    for sequence, confidence in zip(indices.transpose(0, 1), scores.transpose(0, 1)):
        chars, selected, previous = [], [], 0
        for index, score in zip(sequence.tolist(), confidence.tolist()):
            if index and index != previous:
                chars.append(ALPHABET[index - 1]); selected.append(score)
            previous = index
        value = math.exp(sum(math.log(max(v, 1e-12)) for v in selected) / len(selected)) if selected else 0.0
        decoded.append((''.join(chars), value))
    return decoded

def validate_checkpoint(saved, codes):
    """Only same alphabet, heads and reading route are valid warm starts."""
    if (saved.get('alphabet') != ALPHABET or saved.get('height') != HEIGHT
            or saved.get('width') not in (320, 480) or saved.get('codes') != codes
            or saved.get('layouts') != LAYOUTS or saved.get('category_input') != 'raw'):
        raise ValueError('Warm-start checkpoint metadata differs from dataset/model')


def validate_resume_checkpoint(saved, digest, codes, width):
    validate_checkpoint(saved, codes)
    if (saved.get('dataset_digest') != digest or saved.get('width') != width
            or saved.get('reader_revision') != 'v7'):
        raise ValueError('Resume data, width or reader revision differs from checkpoint')


def prefix_beam_search(log_probabilities, beam_size=5):
    """Sum CTC paths per prefix, preserving repeats only after a blank.

    Returns the strongest prefix and its log probability. No whitelist or
    category grammar changes the output. Uses every class at each time step.
    """
    beams = {(): (0.0, -math.inf)}
    def add(a, b):
        if a == -math.inf: return b
        if b == -math.inf: return a
        m = max(a, b)
        return m + math.log(math.exp(a-m) + math.exp(b-m))
    for frame in log_probabilities:
        next_beams = {}
        def update(prefix, blank=-math.inf, nonblank=-math.inf):
            pb, pn = next_beams.get(prefix, (-math.inf, -math.inf))
            next_beams[prefix] = (add(pb, blank), add(pn, nonblank))
        for prefix, (pb, pn) in beams.items():
            total = add(pb, pn)
            update(prefix, blank=total + float(frame[0]))
            for char in range(1, len(frame)):
                lp = float(frame[char])
                if prefix and prefix[-1] == char:
                    update(prefix, nonblank=pn + lp)
                    update(prefix + (char,), nonblank=pb + lp)
                else:
                    update(prefix + (char,), nonblank=total + lp)
        beams = dict(sorted(next_beams.items(), key=lambda item: add(*item[1]), reverse=True)[:beam_size])
    prefix, probabilities = max(beams.items(), key=lambda item: add(*item[1]))
    return prefix, add(*probabilities)


def aligned_character_score(log_probabilities, prefix):
    """Viterbi alignment confidence for the selected output (not calibrated)."""
    if not prefix: return 0.0
    states = [0]
    for char in prefix: states.extend((char, 0))
    scores = [-math.inf] * len(states); scores[0] = 0.0
    paths = [[] for _ in states]
    for frame in log_probabilities:
        new_scores, new_paths = [], []
        for j, char in enumerate(states):
            options = [j]
            if j: options.append(j-1)
            if j > 1 and char and char != states[j-2]: options.append(j-2)
            best = max(options, key=lambda k: scores[k])
            new_scores.append(scores[best] + float(frame[char]))
            new_paths.append(paths[best] + [(j, float(frame[char]))])
        scores, paths = new_scores, new_paths
    end = max((len(states)-1, len(states)-2), key=lambda j: scores[j])
    if scores[end] == -math.inf: return 0.0
    per_char = {}
    for state, probability in paths[end]:
        if state % 2: per_char[state] = max(per_char.get(state, -math.inf), probability)
    return math.exp(sum(per_char.values()) / len(prefix)) if len(per_char) == len(prefix) else 0.0


def decode_beam(logits, beam_size=5):
    probabilities = logits.detach().float().log_softmax(-1).transpose(0, 1).cpu().tolist()
    result = []
    for sequence in probabilities:
        prefix, _ = prefix_beam_search(sequence, beam_size)
        result.append((''.join(ALPHABET[c-1] for c in prefix), aligned_character_score(sequence, prefix)))
    return result


def transform(training=False, width=WIDTH):
    steps = [transforms.Resize((HEIGHT, width))]
    if training:
        steps += [transforms.RandomAffine(degrees=2, translate=(.02, .03), scale=(.95, 1.05), fill=114),
                  transforms.ColorJitter(brightness=.2, contrast=.25),
                  transforms.RandomApply([transforms.GaussianBlur(3, sigma=(.1, .7))], p=.1)]
    steps += [transforms.ToTensor(), transforms.Normalize([.485, .456, .406], [.229, .224, .225])]
    return transforms.Compose(steps)

class NumberReader(nn.Module):
    def __init__(self, code_classes, pretrained=False, layout_classes=None):
        super().__init__()
        base = resnet18(weights=ResNet18_Weights.IMAGENET1K_V1 if pretrained else None)
        # Keep horizontal resolution: 320 pixels -> 40 CTC sequence positions.
        for layer in (base.layer3, base.layer4):
            layer[0].conv1.stride = (2, 1)
            layer[0].downsample[0].stride = (2, 1)
        self.backbone = nn.Sequential(*list(base.children())[:-2])
        self.sequence = nn.LSTM(512, 128, num_layers=2, bidirectional=True, dropout=.1)
        self.digits = nn.Linear(256, len(ALPHABET) + 1)
        self.code = nn.Linear(256, code_classes)
        self.layout = nn.Linear(512, len(LAYOUTS) if layout_classes is None else layout_classes)

    def classify_layout(self, images):
        return self.layout(self.backbone(images).mean(dim=(2, 3)))

    def classify_raw(self, images):
        """Read category/name and layout before a numeric crop removes the header."""
        features = self.backbone(images)
        sequence, _ = self.sequence(features.mean(dim=2).permute(2, 0, 1))
        return self.code(sequence.mean(dim=0)), self.layout(features.mean(dim=(2, 3)))

    def forward(self, images):
        features = self.backbone(images).mean(dim=2).permute(2, 0, 1)
        sequence, _ = self.sequence(features)
        return self.digits(sequence), self.code(sequence.mean(dim=0))

class CropDataset(Dataset):
    def __init__(self, root, records, codes, training=False, width=WIDTH):
        self.root, self.records, self.codes = root, records, codes
        self.transform = transform(training, width)

    def __len__(self):
        return len(self.records)

    def __getitem__(self, index):
        row = self.records[index]
        with Image.open(self.root / row['image']) as original:
            image = ImageOps.exif_transpose(original).convert('RGB')
        layout = row.get('layout', 'one_line')
        return (self.transform(normalize_layout(image, layout)), encode(row['numeric_text']),
                self.codes.index(row['plate_code']), row, self.transform(image), LAYOUTS.index(layout))

def collate(batch):
    images, targets, codes, records, raw, layouts = zip(*batch)
    return (torch.stack(images), torch.cat(targets), torch.tensor([len(t) for t in targets]),
            torch.tensor(codes), records, torch.stack(raw), torch.tensor(layouts))

def verify_dataset(root):
    summary = json.loads((root / 'summary.json').read_text())
    partitions = {name: json.loads((root / (name + '.json')).read_text()) for name in ('train', 'val', 'test')}
    groups, hashes, identities, identifiers = {}, {}, {}, set()
    for split, records in partitions.items():
        for row in records:
            if row['id'] in identifiers:
                raise ValueError('Repeated crop identifier')
            identifiers.add(row['id'])
            for value, seen in [(row['group'], groups), (row['sha256'], hashes),
                                (row['plate_code'] + '|' + row['numeric_text'], identities)]:
                if value in seen and seen[value] != split:
                    raise ValueError('Plate identity, group or identical image crosses reader partitions')
                seen[value] = split
            path = (root / row['image']).resolve()
            if not path.is_relative_to(root.resolve()) or not path.is_file():
                raise ValueError('Unsafe or missing crop path')
            if hashlib.sha256(path.read_bytes()).hexdigest() != row['sha256']:
                raise ValueError('Crop checksum mismatch: ' + row['id'])
            encode(row['numeric_text'])
            if row.get('layout', 'one_line') not in LAYOUTS:
                raise ValueError('Unknown layout: ' + row['id'])
            fields = parse_fields(row['plate_code'], row['numeric_text'])
            if fields is None or (row.get('fields') and row['fields'] != fields):
                raise ValueError('Invalid format or field metadata: ' + row['id'])
    if len(partitions['train']) < 80 or len(partitions['val']) < 10:
        raise ValueError('Insufficient reviewed labels for the first training experiment')
    codes = sorted({r['plate_code'] for rows in partitions.values() for r in rows})
    if codes != summary['plate_codes']:
        raise ValueError('Plate-code metadata mismatch')
    return summary, partitions, codes

def edit_distance(a, b):
    previous = list(range(len(b) + 1))
    for i, first in enumerate(a, 1):
        current = [i]
        for j, second in enumerate(b, 1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j-1] + (first != second)))
        previous = current
    return previous[-1]

@torch.no_grad()
def evaluate(model, loader, codes, device, progress=None):
    model.eval()
    readings = []
    for batch_index, (_, _, _, _, rows, raw, layout_targets) in enumerate(loader, 1):
        code_logits, layout_logits = model.classify_raw(raw.to(device))
        layout_predictions = layout_logits.argmax(-1).tolist()
        # Measure the deployed route: predict layout, unfold original crop, read it.
        normalized = []
        for row, layout_index in zip(rows, layout_predictions):
            with Image.open(loader.dataset.root / row['image']) as original:
                crop = ImageOps.exif_transpose(original).convert('RGB')
            normalized.append(loader.dataset.transform(normalize_layout(crop, LAYOUTS[layout_index])))
        digit_logits, _ = model(torch.stack(normalized).to(device))
        predictions = decode(digit_logits)
        code_confidences = code_logits.softmax(-1).amax(-1).tolist()
        layout_confidences = layout_logits.softmax(-1).amax(-1).tolist()
        predicted_codes = code_logits.argmax(-1).tolist()
        for row, (text, score), code_index, layout_index, code_score, layout_score in zip(rows, predictions, predicted_codes, layout_predictions, code_confidences, layout_confidences):
            readings.append({'id': row['id'], 'expected_numbers': row['numeric_text'], 'predicted_numbers': text,
                             'expected_code': row['plate_code'], 'predicted_code': codes[code_index],
                             'expected_layout': row.get('layout', 'one_line'), 'predicted_layout': LAYOUTS[layout_index],
                             'number_score': score, 'code_score': code_score, 'layout_score': layout_score,
                             'accepted': parse_fields(codes[code_index], text) is not None and min(score, code_score, layout_score) >= .7,
                             'origin_dataset': row.get('origin_dataset', 'unknown'),
                             'severity': row.get('capture', {}).get('severity', 'unspecified'),
                             'repeated_digits': bool(re.search(r'([0-9])\1', row['numeric_text'])),
                             'synthetic': bool(row.get('synthetic', False))})
        if progress is not None: progress(batch_index)
    count = len(readings)
    if not count:
        raise ValueError('Evaluation partition is empty')
    exact_numbers = sum(r['expected_numbers'] == r['predicted_numbers'] for r in readings)
    exact_full = sum(r['expected_numbers'] == r['predicted_numbers'] and r['expected_code'] == r['predicted_code'] for r in readings)
    errors = sum(edit_distance(r['expected_numbers'], r['predicted_numbers']) for r in readings)
    characters = sum(len(r['expected_numbers']) for r in readings)
    metrics = {'count': count, 'exact_numbers': exact_numbers / count, 'exact_full_plate': exact_full / count,
               'character_error_rate': errors / characters,
               'layout_accuracy': sum(r['expected_layout'] == r['predicted_layout'] for r in readings) / count,
               'code_accuracy': sum(r['expected_code'] == r['predicted_code'] for r in readings) / count}
    metrics['by_code'] = {code: {'count': len(subset),
                                'exact_numbers': sum(r['expected_numbers'] == r['predicted_numbers'] for r in subset) / len(subset)}
                          for code in codes if (subset := [r for r in readings if r['expected_code'] == code])}
    metrics['by_origin'] = {origin: {'count': len(subset),
                                    'exact_numbers': sum(r['expected_numbers'] == r['predicted_numbers'] for r in subset) / len(subset),
                                    'exact_full_plate': sum(r['expected_numbers'] == r['predicted_numbers'] and r['expected_code'] == r['predicted_code'] for r in subset) / len(subset)}
                            for origin, synthetic in [('real', False), ('synthetic', True)]
                            if (subset := [r for r in readings if r['synthetic'] == synthetic])}
    metrics['by_origin_and_code'] = {
        origin: {code: {'count': len(subset),
                       'exact_numbers': sum(r['expected_numbers'] == r['predicted_numbers'] for r in subset) / len(subset),
                       'exact_full_plate': sum(r['expected_numbers'] == r['predicted_numbers'] and r['expected_code'] == r['predicted_code'] for r in subset) / len(subset)}
                 for code in codes
                 if (subset := [r for r in readings if r['synthetic'] == synthetic and r['expected_code'] == code])}
        for origin, synthetic in [('real', False), ('synthetic', True)]}
    accepted = [r for r in readings if r['accepted']]
    full_correct = lambda r: r['expected_numbers'] == r['predicted_numbers'] and r['expected_code'] == r['predicted_code']
    metrics['acceptance_at_0_7'] = {'coverage': len(accepted)/count,
        'incorrect_accepted_count': sum(not full_correct(r) for r in accepted),
        'accuracy_among_accepted': sum(full_correct(r) for r in accepted)/len(accepted) if accepted else None,
        'confidence_calibrated': False}
    for field in ('expected_layout', 'severity', 'repeated_digits', 'origin_dataset'):
        metrics['by_' + field] = {str(value): {'count': len(subset),
            'exact_numbers': sum(r['expected_numbers'] == r['predicted_numbers'] for r in subset)/len(subset),
            'exact_full_plate': sum(full_correct(r) for r in subset)/len(subset)}
            for value in sorted({r[field] for r in readings}, key=str)
            if (subset := [r for r in readings if r[field] == value])}
    return metrics, readings

def train(args):
    random.seed(args.seed); torch.manual_seed(args.seed)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    if not torch.cuda.is_available() and not args.allow_cpu:
        raise RuntimeError('Select a Colab GPU runtime. CPU is allowed only with --allow-cpu.')
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    print('Starting number reader on', device,
          torch.cuda.get_device_name(0) if device.type == 'cuda' else '(CPU)', flush=True)
    print('Verifying dataset files...', flush=True)
    summary, partitions, codes = verify_dataset(args.dataset)
    print('Verified:', summary['counts'], '| categories:', len(codes), flush=True)
    for row in partitions['train']:
        target = row['numeric_text']
        required_steps = len(target) + sum(a == b for a,b in zip(target,target[1:]))
        if required_steps > args.width//8:
            raise ValueError('CTC target exceeds available sequence steps: ' + row['id'])
    digest = hashlib.sha256((args.dataset / 'train.json').read_bytes() + (args.dataset / 'val.json').read_bytes()).hexdigest()
    if args.output.exists() and not args.resume:
        raise FileExistsError('Run exists. Use --resume or choose a new output directory.')
    args.output.mkdir(parents=True, exist_ok=True)
    print('Initializing encoder' + (' from checkpoint...' if args.resume else ' (first run may download ImageNet weights)...'), flush=True)
    model = NumberReader(len(codes), pretrained=not (args.resume or args.init_weights)).to(device)
    optimizer = torch.optim.AdamW([{'params': model.backbone.parameters(), 'lr': args.encoder_lr},
                                  {'params': list(model.sequence.parameters()) + list(model.digits.parameters()) + list(model.code.parameters()) + list(model.layout.parameters()), 'lr': args.head_lr}], weight_decay=1e-4)
    if args.init_weights and not args.resume:
        initial = torch.load(args.init_weights, map_location=device, weights_only=True)
        validate_checkpoint(initial, codes)
        model.load_state_dict(initial['model'])
        print('Warm start: loaded v6/v7 weights; optimizer starts fresh.', flush=True)
    criterion = nn.CTCLoss(blank=0, zero_infinity=False)
    start, best, stale, history = 0, -1.0, 0, []
    if args.resume:
        saved = torch.load(args.output / 'last.pt', map_location=device, weights_only=True)
        validate_resume_checkpoint(saved, digest, codes, args.width)
        model.load_state_dict(saved['model']); optimizer.load_state_dict(saved['optimizer'])
        start, best, stale, history = saved['epoch'], saved['best'], saved['stale'], saved['history']
        torch.set_rng_state(saved['torch_rng'].cpu())
        random.setstate(saved['python_rng'])
        if saved.get('cuda_rng') is not None and torch.cuda.is_available():
            torch.cuda.set_rng_state_all([state.cpu() for state in saved['cuda_rng']])
    frequencies = Counter(row['plate_code'] for row in partitions['train'])
    sampler = WeightedRandomSampler([(1 if row.get('synthetic', False) else args.real_weight) /
                                    math.sqrt(frequencies[row['plate_code']]) for row in partitions['train']],
                                   num_samples=len(partitions['train']), replacement=True)
    loaders = {split: DataLoader(CropDataset(args.dataset, rows, codes, split == 'train', args.width),
                                batch_size=args.batch, sampler=sampler if split == 'train' else None, num_workers=0,
                                collate_fn=collate, pin_memory=device.type == 'cuda')
               for split, rows in partitions.items() if rows}
    previous_metadata = json.loads((args.output/'run_metadata.json').read_text()) if args.resume and (args.output/'run_metadata.json').exists() else {}
    (args.output / 'run_metadata.json').write_text(json.dumps({'config': vars(args), 'device': str(device),
        'torch': torch.__version__, 'dataset_digest': digest, 'dataset_summary': summary,
        'training_code_coverage': dict(Counter(r['plate_code'] for r in partitions['train'])),
        'category_input': 'raw', 'reader_revision': 'v7', 'input_size': [HEIGHT, args.width],
        'initial_weights_sha256': hashlib.sha256(args.init_weights.read_bytes()).hexdigest() if args.init_weights else previous_metadata.get('initial_weights_sha256'),
        'architecture': 'ResNet18 spatial encoder -> height mean -> 2-layer BiLSTM (128/direction) -> 13-class CTC; raw category and layout heads',
        'checkpoint_selection': 'mean exact full-plate accuracy across real and synthetic validation origins',
        'note': 'Only codes with training examples are learned. Validation is provisional; no final accuracy claim.'},
        indent=2, ensure_ascii=False, default=str) + '\n')
    if not args.resume:
        print('Training configuration:', args.width, 'pixels; encoder LR', args.encoder_lr, 'head LR', args.head_lr, flush=True)
    else:
        print(f'Resuming after saved epoch {start}; next epoch is {start + 1}.', flush=True)
    for epoch in range(start, args.epochs):
        model.train()
        frozen = epoch < args.freeze_epochs
        model.backbone.requires_grad_(not frozen)
        if frozen:
            model.backbone.eval()
        total_loss = 0.0
        samples = 0
        progress = BatchProgress(args.output, 'train', epoch + 1, args.epochs, len(loaders['train']))
        for batch_index, (images, targets, lengths, code_targets, _, raw, layout_targets) in enumerate(loaders['train'], 1):
            optimizer.zero_grad(set_to_none=True)
            logits, _ = model(images.to(device))
            inputs = torch.full((images.shape[0],), logits.shape[0], dtype=torch.long)
            code_logits, layout_logits = model.classify_raw(raw.to(device))
            loss = (criterion(logits.log_softmax(-1), targets.to(device), inputs, lengths)
                    + .2 * nn.functional.cross_entropy(code_logits, code_targets.to(device))
                    + .2 * nn.functional.cross_entropy(layout_logits, layout_targets.to(device)))
            if not torch.isfinite(loss):
                raise RuntimeError('Non-finite training loss; inspect sequence lengths and labels')
            loss.backward(); nn.utils.clip_grad_norm_(model.parameters(), 5.0); optimizer.step()
            total_loss += float(loss.detach()) * images.shape[0]
            samples += images.shape[0]
            progress(batch_index, total_loss / samples)
        print('Training epoch complete; validating...', flush=True)
        metrics, readings = evaluate(model, loaders['val'], codes, device,
                                     BatchProgress(args.output, 'validation', epoch + 1, args.epochs, len(loaders['val'])))
        score = sum(m['exact_full_plate'] for m in metrics['by_origin'].values()) / len(metrics['by_origin'])
        result = {'epoch': epoch + 1, 'train_loss': total_loss / len(partitions['train']),
                  'selection_score': score, **metrics}
        history.append(result)
        improved = score > best
        if improved:
            best, stale = score, 0
        else:
            stale += 1
        weights = {'model': model.state_dict(), 'codes': codes, 'layouts': LAYOUTS, 'alphabet': ALPHABET,
                   'category_input': 'raw',
                   'reader_revision': 'v7', 'height': HEIGHT, 'width': args.width, 'epoch': epoch + 1, 'dataset_digest': digest}
        if improved:
            temporary = args.output / 'best.tmp'
            torch.save(weights, temporary); temporary.replace(args.output / 'best.pt')
            (args.output / 'validation_readings.json').write_text(json.dumps(readings, indent=2, ensure_ascii=False))
        checkpoint = {**weights, 'optimizer': optimizer.state_dict(), 'best': best, 'stale': stale,
                      'history': history, 'torch_rng': torch.get_rng_state(), 'python_rng': random.getstate(),
                      'cuda_rng': torch.cuda.get_rng_state_all() if torch.cuda.is_available() else None}
        print(f'Saving epoch {epoch + 1} checkpoint to {args.output}...', flush=True)
        temporary = args.output / 'last.tmp'; torch.save(checkpoint, temporary); temporary.replace(args.output / 'last.pt')
        (args.output / 'history.json').write_text(json.dumps(history, indent=2, ensure_ascii=False))
        (args.output / 'progress.json').write_text(json.dumps({'phase': 'checkpoint_saved', 'epoch': epoch + 1,
            'epochs': args.epochs, 'updated_utc': datetime.now(timezone.utc).isoformat()}, indent=2) + '\n')
        print(json.dumps(result), flush=True)
        # Allow several epochs to recover from the early CTC blank-collapse phase.
        if epoch + 1 >= args.min_epochs and stale >= args.patience:
            break
    saved = torch.load(args.output / 'best.pt', map_location=device, weights_only=True)
    model.load_state_dict(saved['model'])
    print('Evaluating best saved checkpoint...', flush=True)
    metrics, readings = evaluate(model, loaders['val'], codes, device,
                                 BatchProgress(args.output, 'final_validation', saved['epoch'], args.epochs, len(loaders['val'])))
    (args.output / 'evaluation.json').write_text(json.dumps({'validation': metrics, 'best_epoch': saved['epoch'],
        'status': 'provisional_development', 'test_evaluated': False}, indent=2, ensure_ascii=False))
    (args.output / 'validation_readings.json').write_text(json.dumps(readings, indent=2, ensure_ascii=False))
    (args.output / 'progress.json').write_text(json.dumps({'phase': 'complete', 'best_epoch': saved['epoch'],
        'updated_utc': datetime.now(timezone.utc).isoformat()}, indent=2) + '\n')
    print('Saved number-reader best.pt:', args.output / 'best.pt', flush=True)

class NeuralPlateReader:
    def __init__(self, weights, device='cpu', min_confidence=.7, decoder='greedy'):
        self.device = torch.device('cuda:0' if str(device) == '0' else str(device))
        saved = torch.load(weights, map_location=self.device, weights_only=True)
        if saved['alphabet'] != ALPHABET or saved['height'] != HEIGHT or saved['width'] not in (320, 480):
            raise ValueError('Reader checkpoint configuration is incompatible')
        self.codes = saved['codes']
        self.category_input = saved.get('category_input', 'normalized')
        if self.category_input not in ('raw', 'normalized'):
            raise ValueError('Incompatible category input route')
        self.layouts = saved.get('layouts', ['one_line'])
        if self.layouts != LAYOUTS[:len(self.layouts)]:
            raise ValueError('Incompatible layout classes')
        layout_classes = saved['model']['layout.weight'].shape[0]
        if len(self.layouts) > 1 and len(self.layouts) != layout_classes:
            raise ValueError('Checkpoint layout head and metadata disagree')
        self.model = NumberReader(len(self.codes), layout_classes=layout_classes).to(self.device)
        self.model.load_state_dict(saved['model']); self.model.eval()
        self.width = saved['width']
        if decoder not in ('greedy', 'beam'): raise ValueError('Unknown decoder')
        self.decoder = decoder
        self.transform = transform(width=self.width); self.min_confidence = min_confidence

    @torch.no_grad()
    def read_crop(self, image):
        raw = self.transform(image.convert('RGB')).unsqueeze(0).to(self.device)
        raw_code_logits = None
        if self.category_input == 'raw':
            raw_code_logits, layout_logits = self.model.classify_raw(raw)
        else:
            layout_logits = self.model.classify_layout(raw)
        if len(self.layouts) > 1:
            layout_probability, layout_index = layout_logits.softmax(-1).max(-1)
            layout = self.layouts[layout_index.item()]
            layout_score = float(layout_probability.item())
        else:
            layout, layout_score = 'one_line', 1.0
        tensor = self.transform(normalize_layout(image, layout)).unsqueeze(0).to(self.device)
        logits, code_logits = self.model(tensor)
        if raw_code_logits is not None:
            code_logits = raw_code_logits
        text, score = (decode_beam(logits) if self.decoder == 'beam' else decode(logits))[0]
        probability, index = code_logits.softmax(-1).max(-1)
        code = self.codes[index.item()]
        fields = parse_fields(code, text)
        valid = fields is not None and min(score, float(probability.item()), layout_score) >= self.min_confidence
        key = (code + '|' + text) if valid else None
        series = number = None
        if valid and code == 'تونس' and re.fullmatch(r'[0-9]+:[0-9]+', text):
            series, number = text.split(':')
        return {'status': 'candidate' if valid else 'unreadable', 'series': series, 'number': number,
                'numeric_text': text if valid else None, 'plate_code': code if valid else None,
                'plate_text': (text + ' [' + code + ']') if valid else None, 'normalized_key': key,
                'ocr_confidence': score, 'plate_code_score': float(probability.item()),
                'layout': layout, 'layout_score': layout_score, 'fields': fields if valid else None,
                'method': 'trained_crnn', 'decoder': self.decoder, 'input_width': self.width, 'raw_numeric_prediction': text,
                'trained_codes': self.codes,
                'reason': None if valid else 'Invalid format or number score below threshold'}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dataset', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--epochs', type=int, default=30)
    parser.add_argument('--batch', type=int, default=16)
    parser.add_argument('--patience', type=int, default=8)
    parser.add_argument('--real-weight', type=float, default=4.0,
                        help='Modest multiplier for scarce real-photo examples during training')
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--width', type=int, choices=(320, 480), default=320)
    parser.add_argument('--init-weights', type=Path)
    parser.add_argument('--encoder-lr', type=float, default=1e-5)
    parser.add_argument('--head-lr', type=float, default=1e-4)
    parser.add_argument('--freeze-epochs', type=int, default=0)
    parser.add_argument('--min-epochs', type=int, default=5)
    parser.add_argument('--resume', action='store_true')
    parser.add_argument('--allow-cpu', action='store_true')
    args = parser.parse_args()
    if args.epochs < 1 or args.batch < 1 or not 1 <= args.real_weight <= 10:
        raise ValueError('Positive epochs/batch required; real-photo sampling weight must be 1–10')
    if args.encoder_lr <= 0 or args.head_lr <= 0 or args.freeze_epochs < 0 or args.min_epochs < 1 or args.patience < 1:
        raise ValueError('Invalid fine-tuning schedule')
    if args.resume and args.init_weights:
        raise ValueError('Use resume OR init-weights, never both')
    torch.set_num_threads(4)
    train(args)

if __name__ == '__main__':
    main()
