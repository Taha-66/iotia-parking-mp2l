"""Local camera/image inference, explicit recorded-result replay, and barrier simulator.

Broker credentials are loaded locally from .env.worker, never from the dashboard.
The simulator does not actuate physical hardware. Use --help for run modes.
"""
import argparse
import json
import os
import re
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = 'iotia/pc-01'


def load_env(path):
    """Read simple KEY=value settings without shell evaluation or secret logging."""
    if path.exists():
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            if not line.strip() or line.lstrip().startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            value = value.strip()
            if len(value) >= 2 and value[0] in ('"', "'", '`') and value[-1] == value[0]:
                value = value[1:-1]
            os.environ.setdefault(key.strip(), value)


def stamp():
    return datetime.now(timezone.utc).isoformat()


COOLDOWN_S = 15  # minimum gap between two reports of the same plate (camera mode)


def key_for(reading):
    """Normalize all 22 Tunisian plate categories recognized by reader-v7."""
    value = reading.get('normalized_key')
    if not isinstance(value, str):
        return None
    value = value.strip()
    if value.startswith('تونس|'):
        value = value.removeprefix('تونس|')
        return value if re.fullmatch(r'[0-9]{1,3}:[0-9]{1,4}', value) else None
    if re.fullmatch(r'[0-9]{1,3}:[0-9]{1,4}', value):
        return value
    if re.fullmatch(
        r'(SOUS_DOUANE\|[0-9]{2}:[0-9]{2}-[0-9]{5}:76'
        r'|CUSTOMS_FLEET\|(?:76-[0-9]{1,8}|[0-9]{1,8})'
        r'|MINISTERIAL\|[0-9]{1,3}-[0-9]{1,8}'
        r'|TRIAL\|[0-9]{1,6}:[0-9]{4}'
        r'|(?:CMD|CD|MD|PAT|CC|MC)\|[0-9]{1,3}:[0-9]{1,4}'
        r'|(?:RS|MILITARY|POLICE|NATIONAL_GUARD|CIVIL_PROTECTION|IT|DN|TRACTOR|AGRICULTURAL_EQUIPMENT|TRAILER|CONSTRUCTION)\|[0-9]{1,8})',
        value,
    ):
        return value
    return None


class FrameVote:
    """Confirm a readable plate when the same key is read in >= `need` of the last `window` frames.

    Webcam frames that are blurred or cut off give partial reads (e.g. "9:2048" for "119:2048").
    'illisible' needs `unreadable_window` consecutive unreadable frames with no readable key among
    them, so a plate entering view (a few partial frames) does not produce an unreadable event."""

    def __init__(self, window=3, need=2, unreadable_window=5):
        from collections import deque
        self.window, self.need, self.unreadable_window = window, need, unreadable_window
        self.frames = deque(maxlen=max(window, unreadable_window))

    def add(self, readings):
        """readings: list of (key, reading) for one frame. Returns confirmed (key, best reading) pairs."""
        def better(a, b):
            return b is None or a.get('ocr_confidence', 0) > b.get('ocr_confidence', 0)
        best = {}
        for key, reading in readings:
            if better(reading, best.get(key)):
                best[key] = reading
        self.frames.append(best)
        recent = list(self.frames)[-self.window:]
        counts, top = {}, {}
        for frame in recent:
            for key, reading in frame.items():
                if key != 'illisible':
                    counts[key] = counts.get(key, 0)+1
                    if better(reading, top.get(key)):
                        top[key] = reading
        confirmed = [(k, top[k]) for k, n in counts.items() if n >= self.need and k in best]
        span = list(self.frames)[-self.unreadable_window:]
        if ('illisible' in best and len(span) == self.unreadable_window
                and all(set(frame) == {'illisible'} for frame in span)):
            confirmed.append(('illisible', max((f['illisible'] for f in span),
                                               key=lambda r: r.get('ocr_confidence', 0))))
        return confirmed


class PresenceGate:
    """Report a confirmed plate once while it stays in view.

    A plate counts as in view while it was read (confirmed or not) within the last `absent_s`
    seconds. After it has been out of view that long, its next confirmation is a new arrival.
    `min_gap_s` is an anti-spam floor between two reports of the same plate."""

    def __init__(self, absent_s=6, min_gap_s=15):
        self.absent_s, self.min_gap_s = absent_s, min_gap_s
        self.last_seen, self.last_report, self.reported_in_view = {}, {}, set()

    def seen(self, keys, now):
        for key in keys:
            self.last_seen[key] = now
        for key in [k for k, t in self.last_seen.items() if now - t > self.absent_s]:
            del self.last_seen[key]
            self.reported_in_view.discard(key)

    def should_report(self, key, now):
        if key in self.reported_in_view or now - self.last_report.get(key, -1e9) < self.min_gap_s:
            return False
        self.reported_in_view.add(key)
        self.last_report[key] = now
        return True


class Receiver:
    def __init__(self, client, mode):
        self.client = client
        # The camera source may be live, but this receiver always simulates a barrier.
        self.mode = 'simulation'
        self.state = 'closed'
        self.closes_at = 0
        self.seen_path = ROOT/'device/.state/commands.json'
        self.lock = threading.RLock()
        try:
            self.seen = set(json.loads(self.seen_path.read_text()))
        except FileNotFoundError:
            self.seen = set()

    def status(self):
        with self.lock:
            if self.closes_at and time.monotonic() >= self.closes_at:
                self.state, self.closes_at = 'closed', 0
            self.client.publish(BASE+'/status', json.dumps({'device_id': 'pc-01', 'state': self.state,
                'mode': self.mode, 'at': stamp()}), qos=1, retain=True)

    def command(self, client, userdata, message):
        if message.retain or len(message.payload) > 4096:
            return
        try:
            command = json.loads(message.payload)
            identifier = str(uuid.UUID(command['id']))
            expiration = datetime.fromisoformat(command['expires_at'].replace('Z', '+00:00'))
            remaining = (expiration - datetime.now(timezone.utc)).total_seconds()
            if command.get('device_id') != 'pc-01' or command.get('command') != 'OPEN_BARRIER' or not 0 < remaining <= 120:
                return
            with self.lock:
                if identifier not in self.seen:
                    # Persist before executing so a QoS-1 duplicate cannot reopen it.
                    self.seen.add(identifier)
                    self.seen_path.parent.mkdir(parents=True, exist_ok=True)
                    temporary = self.seen_path.with_suffix('.tmp')
                    temporary.write_text(json.dumps(sorted(self.seen)))
                    temporary.replace(self.seen_path)
                    self.state, self.closes_at = 'open', time.monotonic()+5
                    print('BARRIERE OUVERTE — simulation, aucune commande matérielle', flush=True)
                client.publish(BASE+'/acks', json.dumps({'id': identifier, 'device_id': 'pc-01',
                    'command': 'OPEN_BARRIER', 'status': 'executed', 'mode': 'simulation', 'at': stamp()}), qos=1, retain=False)
                self.status()
        except (ValueError, KeyError, TypeError, OSError):
            print('Commande rejetée ou état local indisponible.', flush=True)


class LiveStream:
    """Direct PC -> browser video: an MJPEG stream on http://127.0.0.1:PORT/stream.mjpg.

    Bound to 127.0.0.1, so only a browser on this PC can reach it; nothing is exposed to the
    network. The dashboard uses it when opened on this PC and falls back to the cloud frame otherwise.
    """

    def __init__(self, port):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        self.jpeg, self.changed = None, threading.Condition()
        stream = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):   # keep the device console readable
                pass

            def do_GET(self):
                if self.path.startswith('/snapshot.jpg'):
                    # Single image: lets the dashboard check that the PC stream is reachable.
                    with stream.changed:
                        stream.changed.wait_for(lambda: stream.jpeg is not None, timeout=3)
                        jpeg = stream.jpeg
                    if jpeg is None:
                        self.send_error(503); return
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/jpeg')
                    self.send_header('Content-Length', str(len(jpeg)))
                    self.send_header('Cache-Control', 'no-store')
                    self.end_headers(); self.wfile.write(jpeg)
                elif self.path.startswith('/stream.mjpg'):
                    # multipart/x-mixed-replace: the browser replaces the image with each new part.
                    self.send_response(200)
                    self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
                    self.send_header('Cache-Control', 'no-store')
                    self.end_headers()
                    last = None
                    try:
                        while True:
                            with stream.changed:
                                stream.changed.wait_for(lambda: stream.jpeg is not last, timeout=5)
                                jpeg = last = stream.jpeg
                            if jpeg is None:
                                continue
                            self.wfile.write(b'--frame\r\nContent-Type: image/jpeg\r\nContent-Length: '
                                             + str(len(jpeg)).encode() + b'\r\n\r\n' + jpeg + b'\r\n')
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        pass    # the browser closed the page
                else:
                    self.send_error(404)

        self.server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        print(f'Live video for the dashboard: http://127.0.0.1:{port}/stream.mjpg', flush=True)

    def put(self, jpeg):
        with self.changed:
            self.jpeg = jpeg
            self.changed.notify_all()


def draw_overlay(frame, overlay):
    """Copy of the frame with each detected plate box and its reading drawn in green."""
    import cv2
    view = frame.copy()
    for box, key in overlay:
        if box:
            cv2.rectangle(view, tuple(box[:2]), tuple(box[2:]), (0, 200, 0), 2)
            cv2.putText(view, key, (box[0], max(20, box[1]-8)), cv2.FONT_HERSHEY_SIMPLEX, .8, (0, 200, 0), 2)
    return view


def inference_engine():
    """Load the recovered, matching detector/reader only when inference is requested."""
    try:
        from ultralytics import YOLO
        sys.path.insert(0, str(ROOT/'device/vendor'))
        from number_reader_v7 import NeuralPlateReader
    except ImportError as error:
        raise SystemExit('Install the optional inference environment first (README). '+str(error))
    detector = YOLO(ROOT/'models/detector-v6.pt')
    reader = NeuralPlateReader(ROOT/'models/reader-v7.pt', device='cpu')

    def boxes(picture, factor=1, offset=(0, 0)):
        found = []
        for result in detector.predict(picture, conf=.35, verbose=False):
            for box in result.boxes:
                if result.names[int(box.cls.item())] == 'plate':
                    x1, y1, x2, y2 = box.xyxy[0].tolist()
                    found.append(((x1-offset[0])/factor, (y1-offset[1])/factor, (x2-offset[0])/factor,
                                  (y2-offset[1])/factor, float(box.conf.item())))
        return found

    def run(image):
        detections, detector_pass = boxes(image), 'direct'
        if not detections:
            # The detector was trained on scenes with small plates and misses close-ups that fill the
            # frame. Retry once with the image centred on a 3x canvas, then map boxes back.
            from PIL import Image
            factor = 3
            canvas = Image.new('RGB', (image.width*factor, image.height*factor), (128, 128, 128))
            offset = ((canvas.width-image.width)//2, (canvas.height-image.height)//2)
            canvas.paste(image, offset)
            detections, detector_pass = boxes(canvas, 1, offset), 'padded-3x'
        readings = []
        for x1, y1, x2, y2, confidence in detections:
            x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
            crop = image.crop((max(0, x1), max(0, y1), min(image.width, x2), min(image.height, y2)))
            if crop.width and crop.height:
                reading = reader.read_crop(crop)
                reading['detector_confidence'] = confidence
                reading['detector_pass'] = detector_pass
                reading['bbox_xyxy'] = [max(0, x1), max(0, y1), min(image.width, x2), min(image.height, y2)]
                readings.append(reading)
        return readings
    return run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--simulate-receiver', action='store_true', help='Only receive barrier commands and report simulated state')
    modes.add_argument('--replay', type=Path, help='Replay saved OCR JSON; labeled replay, not fresh inference')
    modes.add_argument('--image', type=Path, help='Run actual inference on an image, then listen for commands')
    modes.add_argument('--camera', type=int, help='Run periodic webcam inference, e.g. --camera 0')
    parser.add_argument('--debug-frame', type=Path, help='Camera mode: overwrite this JPEG with each analysed frame (diagnosis)')
    parser.add_argument('--window', action='store_true', help='Camera mode: also show the local OpenCV preview window')
    parser.add_argument('--stream-port', type=int, default=8765,
                        help='Camera mode: live MJPEG video for the dashboard on http://127.0.0.1:PORT (0 = off)')
    args = parser.parse_args()
    load_env(ROOT/'.env.worker')
    for key in ['MQTT_HOST', 'MQTT_USERNAME', 'MQTT_PASSWORD']:
        if not os.getenv(key):
            raise SystemExit('Missing '+key+'. Configure .env.worker locally; do not paste passwords into chat.')
    import paho.mqtt.client as mqtt
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id='iotia-device-'+uuid.uuid4().hex)
    client.username_pw_set(os.getenv('MQTT_DEVICE_USERNAME', os.environ['MQTT_USERNAME']),
                           os.getenv('MQTT_DEVICE_PASSWORD', os.environ['MQTT_PASSWORD']))
    client.tls_set()
    client.will_set(BASE+'/status', 'offline', qos=1, retain=True)
    client.reconnect_delay_set(min_delay=1, max_delay=15)
    mode = 'replay' if args.replay else 'inference' if args.image or args.camera is not None else 'simulation'
    receiver = Receiver(client, mode)

    def on_connect(current, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            print('Broker rejected the device connection.', flush=True)
        else:
            current.subscribe(BASE+'/commands', qos=1)
            print('MQTT connected; subscribed to command topic.', flush=True)
            receiver.status()

    client.on_connect = on_connect
    client.on_message = receiver.command
    client.connect(os.environ['MQTT_HOST'], int(os.getenv('MQTT_PORT', '8883')), keepalive=30)
    client.loop_start()
    camera = None
    try:
        deadline = time.monotonic()+20
        while not client.is_connected() and time.monotonic() < deadline:
            time.sleep(.1)
        if not client.is_connected():
            raise SystemExit('MQTT connection timed out.')

        def publish_reading(reading):
            payload = {'event_id': str(uuid.uuid4()), 'device_id': 'pc-01', 'plaque': key_for(reading),
                'confiance': max(0., min(1., float(reading.get('ocr_confidence', 0)))), 'heure': stamp(), 'source': mode}
            delivery = client.publish(BASE+'/detections', json.dumps(payload), qos=1, retain=False)
            delivery.wait_for_publish(timeout=10)
            if not delivery.is_published():
                raise RuntimeError('Broker delivery was not acknowledged.')
            print(json.dumps({'event_id': payload['event_id'], 'source': mode, 'delivery': 'broker acknowledged'}), flush=True)

        infer = inference_engine() if mode == 'inference' else None
        if args.replay:
            saved = json.loads(args.replay.read_text(encoding='utf-8'))
            readings = saved if isinstance(saved, list) else saved.get('readings', [saved])
            for reading in readings:
                publish_reading(reading)
        if args.image:
            from PIL import Image, ImageOps
            with Image.open(args.image) as original:
                for reading in infer(ImageOps.exif_transpose(original).convert('RGB')):
                    publish_reading(reading)
        if args.camera is not None:
            import cv2
            from PIL import Image
            camera = cv2.VideoCapture(args.camera, cv2.CAP_DSHOW)
            if not camera.isOpened():
                raise SystemExit('Cannot open the requested webcam.')
        heartbeat, capture, cloud_frame = 0, 0, 0
        gate = PresenceGate(absent_s=6, min_gap_s=COOLDOWN_S)
        overlay = []    # last boxes found by the model, drawn on every live frame
        vote = FrameVote(window=3, need=2)
        analysing = threading.Event()
        stream = LiveStream(args.stream_port) if camera is not None and args.stream_port else None

        def analyse(frame):
            """Runs in a background thread so the live video never waits for the model."""
            nonlocal overlay
            try:
                if args.debug_frame:
                    # Diagnosis only: keep the latest analysed frame to check framing, focus and light.
                    cv2.imwrite(str(args.debug_frame), frame)
                frame_reads = [(key_for(r) or 'illisible', r)
                               for r in infer(Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)))]
                overlay = [(r.get('bbox_xyxy'), key) for key, r in frame_reads]
                confirmed = vote.add(frame_reads)
                for key, _ in frame_reads:
                    if key not in dict(confirmed):
                        print(json.dumps({'plate': key, 'pending': 'not confirmed yet (2/3 frames, 5 in a row if unreadable)'}), flush=True)
                gate.seen([key for key, _ in frame_reads], time.monotonic())
                for key, reading in confirmed:
                    # A plate staying in view is reported once; again only after it has left.
                    if gate.should_report(key, time.monotonic()):
                        publish_reading(reading)
                    else:
                        print(json.dumps({'plate': key, 'skipped': 'already reported while in view'}), flush=True)
            except Exception as error:
                print(json.dumps({'analysis_error': str(error)}), flush=True)
            finally:
                analysing.clear()

        while True:
            now = time.monotonic()
            if now >= heartbeat:
                receiver.status(); heartbeat = now+5
            if camera is not None:
                ok, frame = camera.read()
                if not ok:
                    raise RuntimeError('Camera frame unavailable.')
                # One analysis per second at most, and never two at the same time.
                if now >= capture and not analysing.is_set():
                    analysing.set(); capture = now+1
                    threading.Thread(target=analyse, args=(frame.copy(),), daemon=True).start()
                view = draw_overlay(frame, overlay)
                if stream:
                    # Direct PC -> browser video (camera frame rate), served on 127.0.0.1 only.
                    encoded, jpeg = cv2.imencode('.jpg', view, [cv2.IMWRITE_JPEG_QUALITY, 70])
                    if encoded:
                        stream.put(jpeg.tobytes())
                if now >= cloud_frame:
                    # Remote view (phone, other PC): one small frame per second through MQTT -> worker
                    # -> private bucket. 480 px, quality 60, QoS 0 (a lost frame is replaced by the next).
                    cloud_frame = now+1
                    height, width = view.shape[:2]
                    small = cv2.resize(view, (480, round(height*480/width)))
                    encoded, jpeg = cv2.imencode('.jpg', small, [cv2.IMWRITE_JPEG_QUALITY, 60])
                    if encoded and len(jpeg) < 90_000:
                        client.publish(BASE+'/frames', jpeg.tobytes(), qos=0, retain=False)
                if args.window:
                    cv2.imshow('IoTIA - camera PC-01 (q pour quitter)', view)
                    if cv2.waitKey(1) & 0xFF == ord('q'):
                        break
                time.sleep(.03)
            else:
                time.sleep(.1)
    except KeyboardInterrupt:
        pass
    finally:
        if camera is not None:
            camera.release()
            import cv2
            cv2.destroyAllWindows()
        if client.is_connected():
            client.publish(BASE+'/status', 'offline', qos=1, retain=True).wait_for_publish(timeout=5)
        client.disconnect(); client.loop_stop()


if __name__ == '__main__':
    main()
