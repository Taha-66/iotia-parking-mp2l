// Shared catalog of all 22 Tunisian license-plate categories matching reader-v7.pt.
export const PLATE_TYPES = [
  {
    code: 'تونس',
    label: 'Standard / Location',
    group: 'Courant',
    arabic: 'تونس',
    theme: 'dark',
    hint: 'Plaques civiles et de location (1 ou 2 lignes)',
    fields: [
      { key: 'series', label: 'Série', placeholder: '119', maxLength: 3, pattern: '^[0-9]{1,3}$', help: '1 à 3 chiffres' },
      { key: 'number', label: 'Numéro', placeholder: '2048', maxLength: 4, pattern: '^[0-9]{1,4}$', help: '1 à 4 chiffres' }
    ],
    buildKey: ({ series, number }) => `${series}:${number}`,
    parseText: text => {
      const m = /^([0-9]{1,3}):([0-9]{1,4})$/.exec(text);
      return m ? { series: m[1], number: m[2] } : null;
    }
  },
  {
    code: 'RS',
    label: 'Régime suspensif (RS)',
    group: 'Courant',
    arabic: 'ن.ت',
    theme: 'dark',
    hint: 'Véhicules importés sous régime douanier suspensif',
    fields: [
      { key: 'number', label: 'Numéro RS', placeholder: '305653', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `RS|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'SOUS_DOUANE',
    label: 'Sous douane (import temporaire)',
    group: 'Douane & État',
    arabic: '76',
    theme: 'customs',
    hint: 'Année (2 ch.), bureau (2 ch.), série (5 ch.) et code 76',
    fields: [
      { key: 'year', label: 'Année', placeholder: '25', maxLength: 2, pattern: '^[0-9]{2}$', help: '2 chiffres' },
      { key: 'office', label: 'Bureau', placeholder: '31', maxLength: 2, pattern: '^[0-9]{2}$', help: '2 chiffres' },
      { key: 'serial', label: 'Série / numéro', placeholder: '21580', maxLength: 5, pattern: '^[0-9]{5}$', help: '5 chiffres' },
      { key: 'customs_code', label: 'Code douane', placeholder: '76', defaultValue: '76', maxLength: 2, pattern: '^76$', help: 'Fixé à 76' }
    ],
    buildKey: ({ year, office, serial }) => `SOUS_DOUANE|${year}:${office}-${serial}:76`,
    parseText: text => {
      const m = /^([0-9]{2}):([0-9]{2})-([0-9]{5}):(76)$/.exec(text);
      return m ? { year: m[1], office: m[2], serial: m[3], customs_code: m[4] } : null;
    }
  },
  {
    code: 'CUSTOMS_FLEET',
    label: 'Douane (flotte)',
    group: 'Douane & État',
    arabic: 'الديوانة',
    theme: 'customs',
    hint: 'Format 76-1280 ou carré 750356 (laisser préfixe vide si carré)',
    fields: [
      { key: 'prefix', label: 'Préfixe', placeholder: '76', defaultValue: '76', maxLength: 2, optional: true, pattern: '^(76)?$', help: '76 ou vide' },
      { key: 'number', label: 'Numéro', placeholder: '1280', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ prefix, number }) => `CUSTOMS_FLEET|${prefix ? `${prefix}-${number}` : number}`,
    parseText: text => {
      const m = /^(?:(76)-)?([0-9]{1,8})$/.exec(text);
      return m ? { prefix: m[1] || '', number: m[2] } : null;
    }
  },
  {
    code: 'MINISTERIAL',
    label: 'Administration / Ministériel',
    group: 'Douane & État',
    arabic: '—',
    theme: 'red',
    hint: 'Code ministère suivi du numéro (rouge sur blanc)',
    fields: [
      { key: 'prefix', label: 'Code ministère', placeholder: '20', maxLength: 3, pattern: '^[0-9]{1,3}$', help: '1 à 3 chiffres' },
      { key: 'serial', label: 'Numéro', placeholder: '13048', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ prefix, serial }) => `MINISTERIAL|${prefix}-${serial}`,
    parseText: text => {
      const m = /^([0-9]{1,3})-([0-9]{1,8})$/.exec(text);
      return m ? { prefix: m[1], serial: m[2] } : null;
    }
  },
  {
    code: 'MILITARY',
    label: 'Militaire',
    group: 'Corps constitués',
    arabic: '★',
    theme: 'military',
    hint: 'Drapeau tunisien et numéro militaire',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '21551', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `MILITARY|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'POLICE',
    label: 'Police',
    group: 'Corps constitués',
    arabic: 'شرطة',
    theme: 'light',
    hint: 'Plaque blanche longue ou carrée (شرطة)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '19461', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `POLICE|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'NATIONAL_GUARD',
    label: 'Garde nationale',
    group: 'Corps constitués',
    arabic: 'الحرس الوطني',
    theme: 'guard',
    hint: 'Plaque blanche avec drapeau (الحرس الوطني)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '56573', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `NATIONAL_GUARD|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'CIVIL_PROTECTION',
    label: 'Protection civile',
    group: 'Corps constitués',
    arabic: 'الحماية المدنية',
    theme: 'dark',
    hint: 'Plaque noire (الحماية المدنية)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '48216', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `CIVIL_PROTECTION|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  ...[
    ['CMD', 'Diplomatique — CMD', 'ر.ب.د', '01', '46'],
    ['CD', 'Diplomatique — CD', 'س.د', '02', '46'],
    ['MD', 'Diplomatique — MD', 'ب.د', '03', '46'],
    ['PAT', 'Diplomatique — PAT', 'م.أ.ف', '04', '46'],
    ['CC', 'Consulaire — CC', 'س.ق', '05', '46'],
    ['MC', 'Consulaire — MC', 'ب.ق', '06', '46']
  ].map(([code, label, arabic, p1, p2]) => ({
    code,
    label,
    group: 'Diplomatique & Consulaire',
    arabic,
    theme: 'light',
    hint: `Code pays/mission et série (${code} ${arabic})`,
    fields: [
      { key: 'mission_code', label: 'Code mission / pays', placeholder: p2, maxLength: 3, pattern: '^[0-9]{1,3}$', help: '1 à 3 chiffres' },
      { key: 'serial', label: 'Numéro / ordre', placeholder: p1, maxLength: 4, pattern: '^[0-9]{1,4}$', help: '1 à 4 chiffres' }
    ],
    buildKey: ({ mission_code, serial }) => `${code}|${mission_code}:${serial}`,
    parseText: text => {
      const m = /^([0-9]{1,3}):([0-9]{1,4})$/.exec(text);
      return m ? { mission_code: m[1], serial: m[2] } : null;
    }
  })),
  {
    code: 'IT',
    label: 'Immatriculation temporaire (IT)',
    group: 'Spécial & Agricole',
    arabic: 'ت.م',
    theme: 'dark',
    hint: 'Plaque noire temporaire (ت.م)',
    fields: [
      { key: 'number', label: 'Numéro IT', placeholder: '32114', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `IT|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'TRIAL',
    label: 'Véhicule d’essai',
    group: 'Spécial & Agricole',
    arabic: 'ع.ع',
    theme: 'dark',
    hint: 'Numéro d’essai et année sur 4 chiffres',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '125', maxLength: 6, pattern: '^[0-9]{1,6}$', help: '1 à 6 chiffres' },
      { key: 'year', label: 'Année', placeholder: '2026', maxLength: 4, pattern: '^[0-9]{4}$', help: '4 chiffres' }
    ],
    buildKey: ({ number, year }) => `TRIAL|${number}:${year}`,
    parseText: text => {
      const m = /^([0-9]{1,6}):([0-9]{4})$/.exec(text);
      return m ? { number: m[1], year: m[2] } : null;
    }
  },
  {
    code: 'DN',
    label: 'Moto (DN)',
    group: 'Spécial & Agricole',
    arabic: 'د.ن',
    theme: 'dark',
    hint: 'Moto longue ou carrée (د.ن)',
    fields: [
      { key: 'number', label: 'Numéro DN', placeholder: '113385', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `DN|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'TRACTOR',
    label: 'Tracteur agricole',
    group: 'Spécial & Agricole',
    arabic: 'ج ف',
    theme: 'dark',
    hint: 'Tracteur agricole (ج ف)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '145138', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `TRACTOR|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'AGRICULTURAL_EQUIPMENT',
    label: 'Matériel agricole',
    group: 'Spécial & Agricole',
    arabic: 'ا ف',
    theme: 'dark',
    hint: 'Matériel agricole (ا ف)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '2555', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `AGRICULTURAL_EQUIPMENT|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'TRAILER',
    label: 'Remorque',
    group: 'Spécial & Agricole',
    arabic: 'ع م',
    theme: 'dark',
    hint: 'Remorque (ع م)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '124173', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `TRAILER|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  },
  {
    code: 'CONSTRUCTION',
    label: 'Engins de travaux',
    group: 'Spécial & Agricole',
    arabic: 'اش',
    theme: 'dark',
    hint: 'Engins de travaux (اش)',
    fields: [
      { key: 'number', label: 'Numéro', placeholder: '40885', maxLength: 8, pattern: '^[0-9]{1,8}$', help: '1 à 8 chiffres' }
    ],
    buildKey: ({ number }) => `CONSTRUCTION|${number}`,
    parseText: text => (/^[0-9]{1,8}$/.test(text) ? { number: text } : null)
  }
];

export const PLATE_TYPE_MAP = Object.fromEntries(PLATE_TYPES.map(t => [t.code, t]));

export function normalizePlateKey(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^[0-9]{1,3}:[0-9]{1,4}$/.test(trimmed)) return trimmed;
  const stripped = trimmed.replace(/^تونس\|/, '');
  if (/^[0-9]{1,3}:[0-9]{1,4}$/.test(stripped)) return stripped;
  const sep = trimmed.indexOf('|');
  if (sep <= 0) return null;
  const code = trimmed.slice(0, sep);
  const rest = trimmed.slice(sep + 1);
  const type = PLATE_TYPE_MAP[code];
  if (!type || code === 'تونس') return null;
  const parsed = type.parseText(rest);
  return parsed ? type.buildKey(parsed) : null;
}

export function parsePlateKey(plateKey) {
  const key = normalizePlateKey(plateKey);
  if (!key) return null;
  if (!key.includes('|')) {
    const type = PLATE_TYPE_MAP['تونس'];
    return { type, fields: type.parseText(key), key };
  }
  const sep = key.indexOf('|');
  const code = key.slice(0, sep);
  const rest = key.slice(sep + 1);
  const type = PLATE_TYPE_MAP[code];
  return type ? { type, fields: type.parseText(rest), key } : null;
}

export function buildPlateKey(code, rawValues) {
  const type = PLATE_TYPE_MAP[code];
  if (!type) return { error: 'Catégorie de plaque inconnue.' };
  const clean = {};
  for (const field of type.fields) {
    const val = String(rawValues?.[field.key] ?? field.defaultValue ?? '').trim();
    if (!val && !field.optional) return { error: `Champ requis : ${field.label} (${field.help}).` };
    if (!new RegExp(field.pattern).test(val)) return { error: `${field.label} invalide (${field.help}).` };
    clean[field.key] = val;
  }
  const key = type.buildKey(clean);
  if (!normalizePlateKey(key)) return { error: 'Format de plaque invalide.' };
  return { key, fields: clean, type };
}
