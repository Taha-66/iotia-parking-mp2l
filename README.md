# IoTIA Parking — Reconnaissance de plaques tunisiennes & contrôle d'accès IoT-IA

Projet IoT-IA de bout en bout (**MP2L · 2026 — Taha Mabrouk**) : détection et lecture en temps réel des plaques d'immatriculation tunisiennes (**22 catégories**), transport chiffré **MQTT sur TLS** via **EMQX Cloud Serverless**, passerelle **Node.js** avec validation et déduplication, base de données **Supabase** (PostgreSQL, Auth, Realtime, Storage privé, RLS) et tableau de bord opérateur **Next.js**.

---

## 1. Architecture générale du système

```text
Caméra / Image (PC local)
   │  1. Détection (YOLOv8n) + Lecture (CRNN v7) + Vote temporel (2/3)
   ▼
Objet Python (`code/device/main.py`)
   │  MQTT / TLS (port 8883) — compte `device-pc01`
   ▼
Broker EMQX Cloud Serverless (eu-central-1)
   │  MQTT / TLS (port 8883) — compte `backend`
   ▼
Worker Node.js (`code/worker/index.mjs`)
   │  Validation, déduplication, allowlist, gestion des commandes & ACKs
   ▼
Supabase (PostgreSQL + RLS + Realtime + Storage privé)
   ▲
   │  HTTPS / Realtime (clé publique uniquement)
   ▼
Tableau de bord Opérateur Next.js (`code/app/page.jsx`)
```

- **Flux montant (télémétrie & détections)** : `Objet Python` → `Broker EMQX` → `Worker Node.js` → `Supabase` → `Tableau de bord`.
- **Flux descendant (commande barrière)** : `Tableau de bord` → insertion `commands` dans `Supabase` (+ notification `Broadcast`) → `Worker Node.js` → `Broker EMQX` → `Objet Python` (barrière simulée) → `ACK` en sens inverse.
- **Connexions exclusivement sortantes** : l'objet et le worker initient des connexions sortantes TLS (`8883` et `443`) ; aucun tunnel ni ouverture de port entrant n'est nécessaire.

---

## 2. Rôle et fonctions du Broker MQTT (`EMQX Cloud Serverless`)

Le broker **EMQX Cloud Serverless** (`emqxsl.com`, port **8883**, TLS activé avec `rejectUnauthorized: true`) assure le découplage complet entre l'objet périphérique et le backend cloud. L'objet Python ne détient **aucune clé Supabase** et n'accède jamais directement à la base de données.

### 2.1 Séparation des comptes & sécurité

Deux identifiants MQTT distincts sont configurés dans `code/.env.worker` (non versionné) :

| Compte | Composant | Rôle sur le broker |
| --- | --- | --- |
| `device-pc01` | `code/device/main.py` | Publie détections, ACKs, statut et trames vidéo ; s'abonne aux commandes (`iotia/pc-01/commands`). |
| `backend` | `code/worker/index.mjs` | S'abonne aux détections, statuts, ACKs et trames ; publie les commandes vers l'objet. |

Le script `npm run broker` (`code/scripts/configure-broker.mjs`) permet de vérifier l'authentification TLS des deux comptes et le routage bidirectionnel avant toute démonstration.

### 2.2 Contrat des topics MQTT (`iotia/pc-01/*`)

| Topic | Émetteur | Abonné | QoS | Retain | Rôle et contenu JSON |
| --- | --- | --- | --- | --- | --- |
| `iotia/pc-01/detections` | Objet Python | Worker Node | `1` | Non | Envoi d'une détection validée : `event_id` (UUID), `device_id`, `plaque` (clé normalisée ou `null`), `confiance` (`[0, 1]`), `heure` (UTC ISO), `source` (`inference` \| `replay` \| `simulation`). |
| `iotia/pc-01/commands` | Worker Node | Objet Python | `1` | Non | Ordre d'ouverture de barrière : `id` (UUID commande), `device_id`, `command: "OPEN_BARRIER"`, `expires_at` (expiration à 90 s par défaut, 120 s max). |
| `iotia/pc-01/acks` | Objet Python | Worker Node | `1` | Non | Accusé d'exécution renvoyé après ouverture simulée : `id` identique à la commande, `device_id`, `command: "OPEN_BARRIER"`, `status: "executed"`, `mode: "simulation"`, `at`. |
| `iotia/pc-01/status` | Objet Python | Worker Node | `1` | **Oui** | Battement de cœur toutes les 5 s (`state: "open" \| "closed"`, `mode`, `at`). Couplé au **Last Will and Testament (LWT)** : si l'objet coupe brutalement, le broker publie `"offline"` (retenu). |
| `iotia/pc-01/frames` | Objet Python | Worker Node | `0` | Non | Flux vidéo cloud de secours (~1 image/s, JPEG 480 px < 90 Ko) relayé vers le bucket privé Supabase `detections/live/pc-01.jpg`. |

Exemple de message publié sur `iotia/pc-01/detections` :

```json
{
  "event_id": "87add889-dc10-436a-b595-a4cc3d7a41bc",
  "device_id": "pc-01",
  "plaque": "119:2048",
  "confiance": 0.988,
  "heure": "2026-11-12T01:03:27+00:00",
  "source": "inference"
}
```

### 2.3 Fonctions de traitement côté Worker & Objet

1. **Traitement séquentiel des messages (`code/worker/index.mjs`)** : la file de promesses `incoming` traite les événements dans l'ordre afin qu'un accusé (`acks`) ne puisse pas devancer la mise à jour de publication en base.
2. **Validation stricte du protocole (`code/lib/protocol.mjs`)** :
   - `parseDetection()` vérifie `device_id === 'pc-01'`, le format UUID de `event_id`, une horodatation à moins de 5 minutes (`300 000 ms`), une `source` explicite, une confiance dans `[0, 1]` et une clé de plaque conforme aux 22 catégories (`normalizePlateKey`).
   - Les messages `retain` hors `status` et les payloads JSON dépassant `16 Ko` (`4 Ko` côté objet) sont ignorés.
3. **Idempotence & anti-doublons (QoS 1)** :
   - Côté base : `upsert` sur `(event_id, object_index)` avec `ignoreDuplicates: true` ; une redélivrance QoS 1 ne crée jamais de doublon.
   - Côté objet (`Receiver.command`) : l'UUID de chaque commande exécutée est enregistré atomiquement sur disque (`code/device/.state/commands.json`) *avant* l'ouverture simulée, empêchant toute réouverture sur redélivrance.
4. **Contrôle d'autorisation côté serveur uniquement** : l'objet ne décide jamais de l'autorisation ; le worker interroge la table `iot_allowlist` dans Supabase et positionne `authorized` (`true`/`false`). Aucune ouverture automatique n'est déclenchée sur simple lecture OCR : l'ouverture reste une action explicite de l'opérateur.
5. **Cycle de vie & réactivité des commandes** :
   - L'opérateur insère une ligne `queued` dans `commands` et émet un signal `Broadcast` (`iotia-pc-01-commands`).
   - Le worker réagit par **3 voies** : abonnement PostgreSQL `Realtime`, canal `Broadcast` (faible latence) et boucle de secours toutes les `2,5 s`.
   - Réservation atomique (`queued` → `publishing` → `sent`), puis passage à `executed` uniquement à réception d'un ACK valide (sous 30 s et avant `expires_at`). Les commandes expirées passent à `expired`.
6. **Reconnexion & Last Will** :
   - Reconnexion automatique côté Python (`1` à `15 s`) et côté Node.js (`3 s`).
   - Sur `iotia/pc-01/status`, le *Last Will* (`offline`, `retain: true`) informe immédiatement le worker et le tableau de bord en cas de perte brutale de connexion de la caméra.
7. **Relais vidéo non bloquant (`frames`)** : `QoS 0` sans file d'attente — `uploadLatestFrame()` vérifie l'en-tête JPEG (`0xFF 0xD8`) et remplace la trame en cours si une nouvelle arrive pendant l'envoi vers Supabase Storage. (En local sur le même PC, le dashboard lit directement le flux MJPEG sur `http://127.0.0.1:8765/stream.mjpg`).

---

## 3. Pipeline d'IA & stabilisation webcam (`code/device/main.py`)

1. **Détecteur (`detector-v6.pt` — YOLOv8n)** : localise la plaque (`plate`, seuil `0.35`). En cas de gros plan devant la webcam où la passe directe échoue, une seconde passe (`padded-3x`) replace l'image au centre d'un canevas gris 3× puis ramène les boîtes à l'échelle d'origine.
2. **Lecteur neuronal (`reader-v7.pt` — ResNet18 + BiLSTM 2 couches + CTC)** : implémenté dans `code/device/vendor/number_reader_v7.py`, il prédit le numéro (`0-9:-`), le code de catégorie (**22 catégories tunisiennes**) et la disposition géométrique (**6 gabarits** : `one_line`, `two_line`, `customs_columns`, `emblem_above`, `text_above`, `text_below`).
3. **Stabilisation en direct (`FrameVote` & `PresenceGate`)** :
   - `FrameVote` : une plaque n'est confirmée que si la même clé normalisée apparaît dans au moins **2 des 3 dernières images** analysées (et `illisible` seulement après **5 images consécutives** illisibles).
   - `PresenceGate` : une plaque immobile devant la caméra n'est publiée qu'une seule fois tant qu'elle reste visible (`absent_s = 6 s`, délai minimal `min_gap_s = 15 s` entre deux rapports identiques).
4. **Simulateur de barrière (`Receiver`)** : simule l'ouverture pendant `5 s` (`BARRIERE OUVERTE — simulation, aucune commande matérielle`) et renvoie l'ACK sur MQTT.

---

## 4. Jeux de données & poids des modèles

### Composition des datasets utilisés pour l'entraînement

| Modèle | Train | Validation | Test | Total & composition |
| --- | --- | --- | --- | --- |
| **Détecteur v6** (`detector-v6.pt`, 6,22 Mo) | 3 063 | 417 | 466 | **3 946 images de véhicules** (3 240 composites, 706 réelles ; découpage par arrière-plan) |
| **Lecteur v7** (`reader-v7.pt`, 49,04 Mo) | 24 577 | 2 914 | 2 880 | **30 371 recadrages de plaques** (dont 401 / 78 / 9 réels ; 27 gabarits visuels synthétiques) |

### Pourquoi le dataset complet n'est pas hébergé dans GitHub ?

- GitHub impose une **limite stricte de 100 Mo par fichier** (refus automatique au `git push` au-delà de 100 Mo) et recommande de maintenir les dépôts **sous 1 Go**.
- Les archives complètes des jeux de données dépassent toutes cette limite unitaire :
  - `vehicle-plate-detector-v6.zip` : **370,2 Mo**
  - `plate-reader-v7.zip` : **262,5 Mo**
  - `plate-reader-v6.zip` : **158,2 Mo**
  - Dossier `runs/` : journaux, courbes et checkpoints d'entraînement Colab (`vehicle_detector_v6`, `plate_reader_v6`, `plate_reader_v7_a`)
- L'ensemble est donc hébergé sur **Google Drive** (accès en lecture via le lien) :
  - 📁 **Dossier Google Drive (`iot-plates`)** : https://drive.google.com/drive/folders/1IGcXp3PzMlZt4Nkv64bfXUiQo3F2fUSX
- Le dépôt GitHub versionne en contrepartie :
  - le code complet d'inférence, de transport MQTT, du worker et du tableau de bord ;
  - le manifeste de traçabilité et sommes SHA-256 des modèles (`code/device/recovery_manifest.json`) ;
  - les 27 visuels de référence des formats tunisiens (`docs/plates/`).
- Les poids entraînés (`code/models/detector-v6.pt` — 6,22 Mo et `code/models/reader-v7.pt` — 49,04 Mo) sont inclus dans le dépôt. Les environnements locaux (`.env*`, `.venv/`, `node_modules/`) sont exclus via `.gitignore`.

---

## 5. Base de données Supabase & Tableau de bord (`code/app/page.jsx`)

- **Schéma SQL (`code/supabase/schema.sql` & `code/supabase/migrations/`)** :
  - 5 tables sous **Row Level Security (RLS)** : `iot_operators`, `devices`, `detections`, `commands`, `iot_allowlist`, ainsi que la vue `detection_stats`.
  - Seuls les opérateurs enregistrés dans `iot_operators` peuvent lire les détections, gérer l'allowlist (les 22 formats tunisiens définis dans `code/lib/plates.mjs`) et insérer des commandes `OPEN_BARRIER`.
  - Contrainte regex SQL et validation TypeScript/JS alignées sur les 22 catégories tunisiennes.
- **Tableau de bord Next.js 16** :
  - Authentification opérateur Supabase Auth.
  - Flux caméra hybride (MJPEG local fluide sur le PC ou image signée cloud à distance).
  - Affichage visuel réaliste de la plaque détectée, confiance, provenance (`Inférence`, `Relecture`, `Simulation`), barre de barrière animée sur confirmation ACK, historique filtrable et onglet de diagnostic des connexions.

---

## 6. Structure du dépôt

- `code/` : Application complète
  - `app/` : Tableau de bord opérateur Next.js 16 (export statique dans `out/`)
  - `device/` : Script Python (`main.py`), lecteur neuronal (`vendor/number_reader_v7.py`), manifeste SHA-256 (`recovery_manifest.json`)
  - `worker/` : Passerelle Node.js (`index.mjs`) MQTT ↔ Supabase
  - `lib/` : Catalogue des 22 catégories (`plates.mjs`), validation stricte (`protocol.mjs`), adaptation (`records.mjs`), client Supabase (`client.js`)
  - `supabase/` : Schéma SQL, politiques RLS, migrations et requêtes de vérification
  - `scripts/` : Utilitaires de configuration (`configure-broker.mjs`, `configure-supabase.mjs`, `create-operator.mjs`, `reset-operator-password.mjs`, `verify-storage.mjs`)
  - `tests/` : Tests unitaires du protocole et des formats de plaques (`npm test`)
- `rapport/` :
  - `Taha_mabrouk_IoT.pdf` : Compte rendu détaillé du projet
  - `Presentation_Immatriculation_Tunisie_IoT.pdf` : Présentation thématique sur l'immatriculation en Tunisie et la solution IoT-IA
- `docs/` : Cahier des charges, étude des formats tunisiens et extraits visuels (`docs/plates/`)
- `scripts/` : Scripts PowerShell d'installation (`1_INSTALL.ps1`) et de démonstration (`2_START_DEMO.ps1`)

---

## 7. Installation, tests et lancement (local)

1. **Configurer les variables d'environnement** dans `code/` :
   - Copier `code/.env.example` → `code/.env.local` (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`).
   - Copier `code/.env.worker.example` → `code/.env.worker` (identifiants EMQX `backend` / `device-pc01` et clé serveur Supabase).
2. **Installer les dépendances et exécuter les tests** :
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\1_INSTALL.ps1
   ```
   Ou manuellement depuis `code/` :
   ```powershell
   npm.cmd test      # 6/6 tests unitaires de protocole et de formats tunisiens
   npm.cmd run build # build statique Next.js
   ```
3. **Vérifier le broker MQTT (optionnel)** :
   ```powershell
   Set-Location code
   npm.cmd run broker
   ```
4. **Démarrer la démonstration complète** (Worker + Caméra IA + Dashboard `http://127.0.0.1:3000`) :
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\2_START_DEMO.ps1
   ```
   *(Utiliser `-Image <chemin>` pour tester sur une image fixe, ou `-NoDashboard` avec le frontend hébergé.)*
