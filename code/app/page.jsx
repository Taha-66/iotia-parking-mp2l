'use client';
import { useEffect, useState } from 'react';
import { configured, supabase } from '../lib/client';
import { detectionRecord, commandRecord } from '../lib/records.mjs';
import { PLATE_TYPES, PLATE_TYPE_MAP, buildPlateKey, parsePlateKey } from '../lib/plates.mjs';

function time(value) {
  return value ? new Date(value).toLocaleString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: 'short' }) : '—';
}
function fresh(value) { return value && Date.now() - Date.parse(value) < 20_000; }
function Status({ ok, children }) { return <span className={`status ${ok ? 'ok' : 'waiting'}`}><span aria-hidden="true" />{children}</span>; }

function TunisianFlag({ compact = false }) {
  return (
    <svg
      className={`tn-flag-svg ${compact ? 'compact' : ''}`}
      viewBox="0 0 36 24"
      aria-hidden="true"
    >
      <rect width="36" height="24" rx="2" fill="#e10600" />
      <circle cx="18" cy="12" r="6.2" fill="#ffffff" />
      <circle cx="18.7" cy="12" r="4.3" fill="#e10600" />
      <circle cx="20.1" cy="12" r="3.4" fill="#ffffff" />
      <polygon
        points="20.6,9.7 21.2,11.3 22.9,11.3 21.5,12.3 22,13.9 20.6,12.9 19.2,13.9 19.7,12.3 18.3,11.3 20,11.3"
        fill="#e10600"
      />
    </svg>
  );
}

function CustomsEmblem({ compact = false }) {
  return (
    <svg
      className={`tn-douane-svg ${compact ? 'compact' : ''}`}
      viewBox="0 0 40 40"
      aria-hidden="true"
    >
      <circle cx="20" cy="20" r="18.5" fill="#fffdf7" stroke="#6b4423" strokeWidth="2.2" />
      <circle cx="20" cy="20" r="15.2" fill="none" stroke="#c59b43" strokeWidth="1" />
      <text x="20" y="13.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="#6b4423" fontFamily="Tahoma, Arial, sans-serif">الديوانة</text>
      <circle cx="20" cy="20.5" r="4.8" fill="#c59b43" stroke="#6b4423" strokeWidth="1" />
      <path d="M16.5,20.5 L23.5,20.5 M20,17 L20,24" stroke="#6b4423" strokeWidth="1.2" />
      <text x="20" y="32" textAnchor="middle" fontSize="5.2" fontWeight="800" fill="#6b4423" fontFamily="Arial, sans-serif" letterSpacing="0.4">DOUANE</text>
    </svg>
  );
}

function PlateBadge({ plateKey, preview = null, size = 'lg' }) {
  const parsed = preview || (plateKey ? parsePlateKey(plateKey) : null);
  if (!parsed || !parsed.fields) {
    return (
      <div className={`tn-plate empty size-${size}`} aria-label="Aucune plaque lisible">
        <span>{size === 'sm' ? 'Illisible' : 'En attente d’une plaque'}</span>
      </div>
    );
  }
  const { type, fields } = parsed;
  const code = type.code;
  const themeClass = `theme-${type.theme}`;
  const isCompact = size === 'sm';

  if (code === 'تونس') {
    return (
      <div className={`tn-plate ${themeClass} size-${size}`} aria-label={`Plaque ${fields.series} تونس ${fields.number}`}>
        <span className="tn-num">{fields.series || '265'}</span>
        <span className="tn-ar" lang="ar">تونس</span>
        <span className="tn-num">{fields.number || '2312'}</span>
      </div>
    );
  }
  if (code === 'SOUS_DOUANE') {
    const yr = fields.year || '25';
    return (
      <div className={`tn-plate theme-customs size-${size} layout-sous-douane`} aria-label={`Sous douane ${yr} ${fields.office}-${fields.serial}`}>
        <span className="tn-col-stack left">
          <span>{yr[0] || '2'}</span>
          <span>{yr[1] || '5'}</span>
        </span>
        <span className="tn-num tn-customs-main">{fields.office || '31'}-{fields.serial || '21580'}</span>
        <span className="tn-col-stack right">
          <span>7</span>
          <span>6</span>
        </span>
      </div>
    );
  }
  if (code === 'CUSTOMS_FLEET') {
    const hasPrefix = Boolean(fields.prefix);
    return (
      <div className={`tn-plate theme-customs size-${size} ${hasPrefix ? '' : 'layout-douane-sq'}`} aria-label={`Douane ${hasPrefix ? `${fields.prefix}-` : ''}${fields.number}`}>
        <CustomsEmblem compact={isCompact} />
        <span className="tn-num">{hasPrefix ? `${fields.prefix}-` : ''}{fields.number || '1280'}</span>
      </div>
    );
  }
  if (code === 'MINISTERIAL') {
    return (
      <div className={`tn-plate theme-red size-${size}`} aria-label={`Administration ${fields.prefix}-${fields.serial}`}>
        <span className="tn-num">{fields.prefix || '20'}-{fields.serial || '13048'}</span>
      </div>
    );
  }
  if (code === 'MILITARY') {
    return (
      <div className={`tn-plate theme-dark size-${size}`} aria-label={`Militaire ${fields.number}`}>
        <TunisianFlag compact={isCompact} />
        <span className="tn-num">{fields.number || '21551'}</span>
      </div>
    );
  }
  if (code === 'POLICE') {
    return (
      <div className={`tn-plate theme-light size-${size}`} aria-label={`Police ${fields.number}`}>
        <span className="tn-ar" lang="ar">شرطة</span>
        <span className="tn-num">{fields.number || '19461'}</span>
      </div>
    );
  }
  if (code === 'NATIONAL_GUARD') {
    return (
      <div className={`tn-plate theme-light size-${size}`} aria-label={`Garde nationale ${fields.number}`}>
        <span className="tn-num">{fields.number || '56573'}</span>
        <span className="tn-ar" lang="ar">الحرس الوطني</span>
        <TunisianFlag compact={isCompact} />
      </div>
    );
  }
  if (['CMD', 'CD', 'MD', 'PAT', 'CC', 'MC'].includes(code)) {
    return (
      <div className={`tn-plate theme-light size-${size}`} aria-label={`${code} ${fields.mission_code} ${fields.serial}`}>
        <span className="tn-num">{fields.mission_code || '46'}</span>
        <span className="tn-code">{code}</span>
        <span className="tn-ar" lang="ar">{type.arabic}</span>
        <span className="tn-num">{fields.serial || '02'}</span>
      </div>
    );
  }
  if (code === 'TRIAL') {
    return (
      <div className={`tn-plate theme-dark size-${size}`} aria-label={`Essai ${fields.number} ع.ع ${fields.year}`}>
        <span className="tn-num">{fields.number || '125'}</span>
        <span className="tn-ar" lang="ar">ع.ع</span>
        <span className="tn-num">{fields.year || '2026'}</span>
      </div>
    );
  }
  return (
    <div className={`tn-plate ${themeClass} size-${size}`} aria-label={`${type.label} ${fields.number}`}>
      <span className="tn-num">{fields.number || type.fields[0]?.placeholder || '0000'}</span>
      <span className="tn-ar" lang="ar">{type.arabic}</span>
    </div>
  );
}

const PC_STREAM = 'http://127.0.0.1:8765';
function CameraPanel({ active }) {
  const [src, setSrc] = useState(null);
  const [state, setState] = useState('waiting');
  const [direct, setDirect] = useState(false);

  useEffect(() => {
    if (!active) { setDirect(false); return; }
    let cancelled = false, timer;
    function probe() {
      const image = new Image();
      const done = ok => { if (!cancelled) { setDirect(ok); if (!ok) timer = setTimeout(probe, 10_000); } };
      const timeout = setTimeout(() => { image.src = ''; done(false); }, 2500);
      image.onload = () => { clearTimeout(timeout); done(true); };
      image.onerror = () => { clearTimeout(timeout); done(false); };
      image.src = `${PC_STREAM}/snapshot.jpg?t=${Date.now()}`;
    }
    probe();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active]);

  useEffect(() => {
    if (!active) { setState('offline'); return; }
    if (direct) { setState('live'); return; }
    let cancelled = false, timer, current = null, signed = null, signedUntil = 0;
    async function poll() {
      try {
        if (Date.now() > signedUntil) {
          const { data, error } = await supabase.storage.from('detections').createSignedUrl('live/pc-01.jpg', 120);
          if (error) throw error;
          signed = data.signedUrl; signedUntil = Date.now() + 100_000;
        }
        const response = await fetch(`${signed}&t=${Date.now()}`, { cache: 'no-store' });
        if (!response.ok) throw Error(String(response.status));
        const modified = Date.parse(response.headers.get('last-modified'));
        const blob = await response.blob();
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        if (current) URL.revokeObjectURL(current);
        current = url; setSrc(url);
        setState(Number.isFinite(modified) && Date.now() - modified > 15_000 ? 'stale' : 'live');
      } catch { if (!cancelled) setState('waiting'); }
      if (!cancelled) timer = setTimeout(poll, 1000);
    }
    poll();
    return () => { cancelled = true; clearTimeout(timer); if (current) URL.revokeObjectURL(current); };
  }, [active, direct]);

  const labels = {
    live: direct ? 'En direct · liaison directe PC' : 'En direct · via le cloud',
    stale: 'Image figée',
    waiting: 'En attente de la caméra',
    offline: 'Caméra hors ligne'
  };

  return (
    <section className="card camera-panel" aria-label="Caméra en direct">
      <div className="panel-heading">
        <div>
          <h2>Caméra en direct · PC-01</h2>
          <p className="panel-sub">{direct ? 'Flux MJPEG local sans latence cloud.' : 'Flux cloud sécurisé (1 image/s).'}</p>
        </div>
        <Status ok={state === 'live'}>{labels[state]}</Status>
      </div>
      <div className={`camera-view ${state === 'live' ? '' : 'dimmed'}`}>
        {active && direct ? (
          <img src={`${PC_STREAM}/stream.mjpg`} alt="Vidéo en direct de la webcam du PC, avec les plaques trouvées par le modèle" onError={() => setDirect(false)} />
        ) : src && state !== 'offline' ? (
          <img src={src} alt="Dernière image analysée par le modèle sur la webcam du PC" />
        ) : (
          <div className="camera-placeholder">
            <strong>{active ? 'Connexion au flux vidéo…' : 'Flux vidéo inactif'}</strong>
            <p>{active ? 'La première image arrive dès que la webcam du PC est lancée.' : 'Connectez-vous et lancez la webcam du PC pour visualiser les détections.'}</p>
          </div>
        )}
      </div>
      <p className="camera-note">Les cadres verts affichent les plaques localisées par YOLOv8n et lues par le lecteur neuronal.</p>
    </section>
  );
}

function defaultValuesFor(type) {
  const values = {};
  for (const field of type.fields) values[field.key] = field.defaultValue ?? '';
  return values;
}

function AllowlistPanel({ vehicles, unlocked, busy, onAdd, onRemove }) {
  const [selectedCode, setSelectedCode] = useState('تونس');
  const [fieldValues, setFieldValues] = useState(() => defaultValuesFor(PLATE_TYPE_MAP['تونس']));
  const [label, setLabel] = useState('');
  const [search, setSearch] = useState('');

  const activeType = PLATE_TYPE_MAP[selectedCode] || PLATE_TYPES[0];
  const quickCodes = ['تونس', 'RS', 'SOUS_DOUANE', 'MINISTERIAL', 'CD', 'MILITARY'];
  const groups = ['Courant', 'Douane & État', 'Corps constitués', 'Diplomatique & Consulaire', 'Spécial & Agricole'];

  function selectType(code) {
    const next = PLATE_TYPE_MAP[code];
    if (!next) return;
    setSelectedCode(code);
    setFieldValues(defaultValuesFor(next));
  }

  function updateField(key, value) {
    const cleaned = value.replace(/[^0-9]/g, '');
    setFieldValues(prev => ({ ...prev, [key]: cleaned }));
  }

  const previewFields = {};
  for (const f of activeType.fields) {
    previewFields[f.key] = fieldValues[f.key] || f.placeholder;
  }
  const built = buildPlateKey(selectedCode, fieldValues);
  const filteredVehicles = vehicles.filter(v => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    const parsed = parsePlateKey(v.plate_key);
    return v.plate_key.toLowerCase().includes(q)
      || (v.label || '').toLowerCase().includes(q)
      || (parsed?.type.label || '').toLowerCase().includes(q);
  });

  async function handleSubmit(e) {
    e.preventDefault();
    const ok = await onAdd(selectedCode, fieldValues, label);
    if (ok) {
      setFieldValues(defaultValuesFor(activeType));
      setLabel('');
    }
  }

  return (
    <section className="allowlist-section">
      <form className="card vehicle-builder" onSubmit={handleSubmit}>
        <div className="builder-header">
          <div>
            <h2>Ajouter un véhicule autorisé</h2>
            <p className="panel-sub">Choisissez le type de plaque tunisienne : les champs s’adaptent automatiquement.</p>
          </div>
          <div className="builder-preview">
            <span className="preview-label">Aperçu en direct</span>
            <PlateBadge preview={{ type: activeType, fields: previewFields }} size="md" />
            <code className="preview-key">{built.key || activeType.buildKey(previewFields)}</code>
          </div>
        </div>

        <div className="quick-types" role="group" aria-label="Formats fréquents">
          {quickCodes.map(code => {
            const t = PLATE_TYPE_MAP[code];
            return (
              <button
                type="button"
                key={code}
                className={`type-chip ${selectedCode === code ? 'active' : ''}`}
                onClick={() => selectType(code)}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="builder-controls">
          <label className="field-control category-select">
            <span>Catégorie complète ({PLATE_TYPES.length} types)</span>
            <select value={selectedCode} onChange={e => selectType(e.target.value)}>
              {groups.map(group => (
                <optgroup key={group} label={group}>
                  {PLATE_TYPES.filter(t => t.group === group).map(t => (
                    <option key={t.code} value={t.code}>{t.label} ({t.arabic})</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <small>{activeType.hint}</small>
          </label>

          <div className={`dynamic-fields cols-${Math.min(activeType.fields.length, 4)}`}>
            {activeType.fields.map(field => (
              <label key={`${selectedCode}-${field.key}`} className="field-control">
                <span>{field.label}{field.optional ? ' (optionnel)' : ''}</span>
                <input
                  inputMode="numeric"
                  required={!field.optional}
                  readOnly={field.key === 'customs_code'}
                  maxLength={field.maxLength}
                  placeholder={field.placeholder}
                  value={fieldValues[field.key] ?? ''}
                  onChange={e => updateField(field.key, e.target.value)}
                />
                <small>{field.help}</small>
              </label>
            ))}
          </div>

          <div className="builder-submit-row">
            <label className="field-control label-input">
              <span>Libellé / propriétaire</span>
              <input
                required
                maxLength={100}
                placeholder="Ex. Véhicule direction, Douane, Mission…"
                value={label}
                onChange={e => setLabel(e.target.value)}
              />
            </label>
            <button className="primary submit-allowlist" disabled={!unlocked || busy}>
              {busy ? 'Ajout…' : 'Autoriser ce véhicule'}
            </button>
          </div>
        </div>
      </form>

      <div className="card table-card">
        <div className="section-heading">
          <div>
            <h2>Liste des véhicules autorisés ({vehicles.length})</h2>
            <p>Toutes catégories tunisiennes reconnues par le lecteur neuronal.</p>
          </div>
          <label className="search-label">
            <span>Filtrer l’allowlist</span>
            <input placeholder="Plaque, catégorie ou libellé…" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Aperçu plaque</th>
                <th>Catégorie</th>
                <th>Clé normalisée</th>
                <th>Libellé</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredVehicles.map(v => {
                const parsed = parsePlateKey(v.plate_key);
                return (
                  <tr key={v.id}>
                    <td><PlateBadge plateKey={v.plate_key} size="sm" /></td>
                    <td><span className="cat-pill">{parsed?.type.label || 'Standard'}</span></td>
                    <td className="plate-cell"><code>{v.plate_key}</code></td>
                    <td>{v.label}</td>
                    <td><button className="text-button danger" disabled={busy} onClick={() => onRemove(v.id)}>Retirer</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!filteredVehicles.length && (
            <div className="table-empty">
              <strong>{search ? 'Aucun véhicule correspondant' : 'Aucun véhicule autorisé pour le moment.'}</strong>
              <p>{search ? 'Essayez un autre numéro ou libellé.' : 'Sélectionnez une catégorie ci-dessus pour autoriser une première plaque.'}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default function Dashboard() {
  const [session, setSession] = useState(null);
  const [tab, setTab] = useState('activity');
  const [events, setEvents] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [commands, setCommands] = useState([]);
  const [devices, setDevices] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingCommand, setPendingCommand] = useState(null);
  const [loading, setLoading] = useState(configured);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setLoading(false); });
    const { data } = supabase.auth.onAuthStateChange((_event, value) => {
      setSession(value);
      if (!value) { setEvents([]); setVehicles([]); setCommands([]); setDevices([]); }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) return;
    let cancelled = false, timer, refreshing = false;
    async function refresh() {
      if (cancelled || refreshing) return;
      refreshing = true;
      try {
        const results = await Promise.all([
          supabase.from('detections').select('*').order('created_at', { ascending: false }).limit(100),
          supabase.from('iot_allowlist').select('*').order('created_at', { ascending: false }),
          supabase.from('commands').select('*').order('issued_at', { ascending: false }).limit(10),
          supabase.from('devices').select('*'),
          supabase.from('iot_operators').select('user_id').eq('user_id', session.user.id).maybeSingle()
        ]);
        const failure = results.find(r => r.error);
        if (failure) throw Error(failure.error.message);
        if (!results[4].data) throw Error('Votre compte doit être ajouté aux opérateurs du projet.');
        if (!cancelled) {
          setEvents(results[0].data.map(detectionRecord)); setVehicles(results[1].data); setCommands(results[2].data.map(commandRecord));
          setDevices(results[3].data); setError(''); setLoading(false);
        }
      } catch (e) { if (!cancelled) { setError(e.message); setLoading(false); } }
      refreshing = false;
    }
    const channel = supabase.channel(`parking-${session.user.id}`);
    for (const table of ['detections', 'commands', 'devices', 'iot_allowlist', 'iot_operators']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, refresh);
    }
    channel.subscribe();
    timer = setInterval(refresh, 10_000);
    setLoading(true); refresh();
    return () => { cancelled = true; clearInterval(timer); supabase.removeChannel(channel); };
  }, [session]);

  async function signIn(e) {
    e.preventDefault(); setBusy(true); setError('');
    try { const { error } = await supabase.auth.signInWithPassword({ email, password }); if (error) throw error; setPassword(''); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function addVehicle(code, values, labelText) {
    setBusy(true); setError(''); setNotice('');
    try {
      const built = buildPlateKey(code, values);
      if (built.error) throw Error(built.error);
      if (!labelText.trim()) throw Error('Ajoutez un libellé pour identifier ce véhicule.');
      const { data, error } = await supabase
        .from('iot_allowlist')
        .insert({ plate_key: built.key, label: labelText.trim(), created_by: session.user.id })
        .select()
        .single();
      if (error) throw error;
      setVehicles(previous => [data, ...previous]);
      setNotice(`Véhicule ${built.key} (${built.type.label}) ajouté à la liste autorisée.`);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function removeVehicle(id) {
    setBusy(true); setError('');
    try { const { error } = await supabase.from('iot_allowlist').delete().eq('id', id); if (error) throw error; setVehicles(v => v.filter(x => x.id !== id)); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function openBarrier() {
    setBusy(true); setError(''); setNotice('');
    try {
      const { data, error } = await supabase.from('commands').insert({ device_id: 'pc-01', action: 'OPEN_BARRIER', issued_by: session.user.id }).select().single();
      if (error) throw error;
      const nudge = supabase.channel('iotia-pc-01-commands');
      nudge.httpSend('queued', { id: data.id }).catch(() => {}).finally(() => supabase.removeChannel(nudge));
      setCommands(c => [commandRecord(data), ...c].slice(0, 10)); setPendingCommand(data.id); setNotice('Commande en attente. L’ouverture sera confirmée par l’appareil.');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!pendingCommand) return;
    const status = commands.find(c => c.id === pendingCommand)?.status;
    if (status === 'acknowledged') { setNotice('Ouverture confirmée par l’appareil.'); setPendingCommand(null); }
    else if (status === 'failed' || status === 'expired') {
      setNotice(''); setError(status === 'failed' ? 'La commande n’a pas pu être transmise.' : 'La commande a expiré sans confirmation de l’appareil.');
      setPendingCommand(null);
    }
  }, [commands, pendingCommand]);

  const worker = devices.find(d => d.id === 'worker');
  const device = devices.find(d => d.id === 'pc-01');
  const online = fresh(worker?.last_seen) && worker?.state === 'connected';
  const deviceOnline = device?.status === 'online' && fresh(device?.last_seen);
  const latest = events[0];
  const latestParsed = latest?.plate_key ? parsePlateKey(latest.plate_key) : null;
  const lastCommand = commands[0];
  const commandLabels = {
    queued: 'En attente',
    publishing: 'Transmission',
    published: 'Envoyée · confirmation attendue',
    acknowledged: 'Confirmée par l’appareil',
    failed: 'Échec d’envoi',
    expired: 'Expirée'
  };
  const results = events.filter(e => {
    if (!filter) return true;
    const q = filter.toLowerCase();
    const p = e.plate_key ? parsePlateKey(e.plate_key) : null;
    return (e.plate_key || '').toLowerCase().includes(q) || (p?.type.label || '').toLowerCase().includes(q);
  });
  const unlocked = Boolean(session) && !loading && !error;
  const authorizedCount = events.filter(e => e.authorized).length;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a href="#main" className="wordmark"><span className="brand-mark" aria-hidden="true">i</span>IoTIA<span className="brand-dot">.</span></a>
        <p className="sidebar-intro">Contrôle des accès<br />Parking connecté</p>
        <nav aria-label="Navigation principale">
          <button className={tab === 'activity' ? 'active' : ''} onClick={() => setTab('activity')}>
            <span>Activité des entrées</span>
            <span className="nav-count">{events.length}</span>
          </button>
          <button className={tab === 'allowlist' ? 'active' : ''} onClick={() => setTab('allowlist')}>
            <span>Véhicules autorisés</span>
            <span className="nav-count">{vehicles.length}</span>
          </button>
          <button className={tab === 'setup' ? 'active' : ''} onClick={() => setTab('setup')}>
            <span>Connexions</span>
          </button>
        </nav>
        <div className="device-summary">
          <span className="device-name">Point d’accès</span>
          <strong>Entrée principale</strong>
          <span>PC-01 · 22 formats tunisiens</span>
          <Status ok={deviceOnline}>{deviceOnline ? 'Appareil connecté' : 'En attente de l’appareil'}</Status>
        </div>
        <div className="sidebar-footer">Projet IoT · MP2L<br />Reconnaissance de plaques tunisiennes</div>
      </aside>

      <main id="main">
        <header className="topbar">
          <span>Parking / <strong>{tab === 'allowlist' ? 'Véhicules autorisés' : tab === 'setup' ? 'Connexions' : 'Activité'}</strong></span>
          <div>
            <Status ok={online}>{online ? 'MQTT connecté' : 'MQTT non connecté'}</Status>
            {session && <button className="text-button" onClick={() => supabase.auth.signOut()}>Déconnexion</button>}
          </div>
        </header>

        <div className="page-content">
          <div className="page-title">
            <div>
              <h1>{tab === 'allowlist' ? 'Véhicules autorisés' : tab === 'setup' ? 'Connexions du projet' : 'Activité des entrées'}</h1>
              <p>{tab === 'allowlist' ? 'Ajoutez n’importe quelle catégorie de plaque tunisienne (civile, RS, douane, ministère, diplomatique…).' : tab === 'setup' ? 'Vérifiez chaque maillon avant la démonstration.' : 'Supervision vidéo en direct, détection multi-catégories et commande de barrière.'}</p>
            </div>
            {tab === 'activity' && <span className={`live-pill ${online ? 'ok' : ''}`}>{online ? '● Temps réel actif' : '○ En attente'}</span>}
          </div>

          {error && <div className="alert error" role="alert"><span>{error}</span><button aria-label="Fermer l’alerte" onClick={() => setError('')}>Fermer</button></div>}
          {notice && <div className="alert success" role="status"><span>{notice}</span><button aria-label="Fermer la notification" onClick={() => setNotice('')}>Fermer</button></div>}

          {!configured && (
            <div className="setup-banner">
              <div>
                <strong>Le tableau de bord est prêt à être connecté.</strong>
                <p>Aucune donnée réelle n’est affichée. Connectez le projet Supabase, puis le broker et la caméra.</p>
              </div>
              <button className="secondary" onClick={() => setTab('setup')}>Voir les connexions</button>
            </div>
          )}

          {configured && !session && (
            <form className="card login-panel" onSubmit={signIn}>
              <h2>Connexion opérateur</h2>
              <p>Utilisez le compte autorisé pour ce parking.</p>
              <label>Adresse e-mail<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
              <label>Mot de passe<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
              <button className="primary" disabled={busy}>{busy ? 'Connexion…' : 'Se connecter'}</button>
            </form>
          )}

          {tab === 'activity' && (
            <>
              {session && (
                <section className="kpi-strip" aria-label="Indicateurs de session">
                  <div className="kpi-card">
                    <span>Détections récentes</span>
                    <strong>{events.length}</strong>
                    <small>{authorizedCount} autorisées sur les 100 dernières</small>
                  </div>
                  <div className="kpi-card">
                    <span>Véhicules en liste blanche</span>
                    <strong>{vehicles.length}</strong>
                    <small>22 formats tunisiens supportés</small>
                  </div>
                  <div className="kpi-card">
                    <span>Dernière commande barrière</span>
                    <strong>{lastCommand ? commandLabels[lastCommand.status] : 'Aucune'}</strong>
                    <small>{lastCommand ? time(lastCommand.created_at) : 'Prêt pour ouverture manuelle'}</small>
                  </div>
                </section>
              )}

              <section className="ops-grid" aria-label="Caméra, dernière détection et barrière">
                <CameraPanel active={unlocked && deviceOnline} />
                <div className="ops-side">
                  <div className="card detection-panel">
                    <div className="panel-heading">
                      <h2>Dernière détection</h2>
                      <span>{latest ? time(latest.received_at) : 'Aucun événement reçu'}</span>
                    </div>
                    <div className="plate-area">
                      <PlateBadge plateKey={latest?.plate_key} size="lg" />
                      <div className="detection-verdict">
                        <span className={`tag ${latest?.authorized ? 'allowed' : 'unknown'}`}>
                          {latest ? latest.authorized ? 'Véhicule autorisé' : latest.plate_key ? 'Véhicule inconnu' : 'Plaque illisible' : 'En attente'}
                        </span>
                        {latestParsed && <span className="cat-pill">{latestParsed.type.label}</span>}
                      </div>
                    </div>
                    <dl className="detection-details">
                      <div><dt>Confiance</dt><dd>{latest ? `${Math.round(latest.confidence * 100)} %` : '—'}</dd></div>
                      <div><dt>Provenance</dt><dd>{latest ? ({ inference: 'Inférence', replay: 'Relecture', simulation: 'Simulation' }[latest.source]) : '—'}</dd></div>
                      <div><dt>Clé</dt><dd><code>{latest?.plate_key || '—'}</code></dd></div>
                    </dl>
                  </div>

                  <div className="card barrier-panel">
                    <div className="panel-heading">
                      <h2>Barrière · Entrée principale</h2>
                      <Status ok={deviceOnline}>{deviceOnline ? 'Connectée' : 'Hors ligne'}</Status>
                    </div>
                    <div className="barrier-visual" aria-hidden="true">
                      <div className="barrier-post" />
                      <div className={`barrier-arm ${deviceOnline && device?.state === 'open' ? 'open' : ''}`} />
                      <div className="barrier-ground" />
                    </div>
                    <strong className="barrier-state">
                      {!deviceOnline ? 'État non confirmé' : device.state === 'open' ? 'Barrière ouverte' : device.state === 'closed' ? 'Barrière fermée' : 'État non confirmé'}
                    </strong>
                    <p>{device?.mode === 'simulation' ? 'Récepteur de démonstration · barrière simulée' : 'Confirmation attendue du récepteur MQTT.'}</p>
                    <button
                      className="primary open-button"
                      onClick={openBarrier}
                      disabled={!unlocked || !online || !deviceOnline || busy || ['queued', 'publishing'].includes(lastCommand?.status)}
                    >
                      {busy ? 'Envoi…' : 'Ouvrir la barrière'}
                    </button>
                    <div className="command-status" aria-live="polite">
                      {lastCommand ? `${commandLabels[lastCommand.status]} · ${time(lastCommand.created_at)}` : 'Aucune commande envoyée'}
                    </div>
                  </div>
                </div>
              </section>

              <section className="card table-card history-section">
                <div className="section-heading">
                  <div>
                    <h2>Historique des détections</h2>
                    <p>Les 100 derniers événements validés par le worker MQTT.</p>
                  </div>
                  <label className="search-label">
                    <span>Rechercher une plaque ou catégorie</span>
                    <input placeholder="Numéro, série ou catégorie…" value={filter} onChange={e => setFilter(e.target.value)} />
                  </label>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Réception</th>
                        <th>Plaque</th>
                        <th>Catégorie</th>
                        <th>Autorisation</th>
                        <th>Confiance</th>
                        <th>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.map(event => {
                        const parsed = event.plate_key ? parsePlateKey(event.plate_key) : null;
                        return (
                          <tr key={event.event_id}>
                            <td>{time(event.received_at)}</td>
                            <td><PlateBadge plateKey={event.plate_key} size="sm" /></td>
                            <td><span className="cat-pill">{parsed ? parsed.type.label : '—'}</span></td>
                            <td>
                              <span className={`tag ${event.authorized ? 'allowed' : 'unknown'}`}>
                                {event.authorized ? 'Autorisée' : event.plate_key ? 'Inconnue' : 'À vérifier'}
                              </span>
                            </td>
                            <td>{Math.round(event.confidence * 100)} %</td>
                            <td>{{ inference: 'Inférence', replay: 'Relecture', simulation: 'Simulation' }[event.source]}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {!results.length && (
                    <div className="table-empty">
                      <strong>{loading ? 'Chargement de l’historique…' : filter ? 'Aucune plaque correspondante' : 'L’historique commence à la première détection.'}</strong>
                      <p>{filter ? 'Essayez une autre série, un autre numéro ou une catégorie.' : 'Les événements reçus via MQTT seront enregistrés ici.'}</p>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}

          {tab === 'allowlist' && (
            <AllowlistPanel
              vehicles={vehicles}
              unlocked={unlocked}
              busy={busy}
              onAdd={addVehicle}
              onRemove={removeVehicle}
            />
          )}

          {tab === 'setup' && (
            <section className="card connections">
              <ol>
                <li>
                  <div>
                    <h2>Base de données et accès opérateur</h2>
                    <p>Projet Supabase actif : détections, véhicules autorisés (22 catégories) et commandes sous Row Level Security.</p>
                  </div>
                  <Status ok={Boolean(session)}>{session ? 'Opérateur connecté' : configured ? 'Connexion opérateur requise' : 'À configurer'}</Status>
                </li>
                <li>
                  <div>
                    <h2>Broker MQTT en ligne</h2>
                    <p>EMQX Cloud Serverless (TLS :8883). Le worker valide les plaques et transmet les commandes d’ouverture.</p>
                  </div>
                  <Status ok={online}>{online ? 'Connecté' : 'En attente du worker'}</Status>
                </li>
                <li>
                  <div>
                    <h2>Caméra et récepteur de commandes</h2>
                    <p>YOLOv8n + lecteur neuronal v7 en local sur PC. Le récepteur simule la barrière et renvoie l’accusé (ACK).</p>
                  </div>
                  <Status ok={deviceOnline}>{deviceOnline ? 'Connecté' : 'En attente de l’appareil'}</Status>
                </li>
                <li>
                  <div>
                    <h2>Interface web &amp; flux vidéo</h2>
                    <p>Tableau de bord Next.js (export statique ou local) ; flux vidéo MJPEG direct sur le PC et relais cloud de secours.</p>
                  </div>
                  <span className="optional">Next.js · HTTP/S</span>
                </li>
              </ol>
              <p className="setup-help">Les identifiants du broker et la clé secrète Supabase restent strictement dans <code>.env.worker</code> sur le PC local.</p>
            </section>
          )}

          <footer className="page-footer">
            <span>IoTIA · Entrée principale · 22 catégories tunisiennes</span>
            <span>La confiance du modèle n’est pas une mesure de précision.</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
