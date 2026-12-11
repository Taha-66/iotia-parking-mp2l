# Application IoTIA Parking — Guide technique (`code/`)

Ce dossier contient le code complet de l'application : tableau de bord Next.js (`app/`), passerelle MQTT ↔ Supabase (`worker/`), client d'inférence et simulateur de barrière Python (`device/`), schéma SQL/RLS (`supabase/`) et tests unitaires (`tests/`).

Pour l'architecture détaillée, les **fonctions du broker MQTT (EMQX Cloud Serverless)**, le pipeline d'IA et les datasets, consulter le [README principal](../README.md).

---

## 1. Prérequis et variables d'environnement

1. Copier `.env.example` vers `.env.local` (paramètres publics du navigateur) :
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
2. Copier `.env.worker.example` vers `.env.worker` (paramètres privés du worker et de l'objet Python, **jamais versionnés**) :
   - `MQTT_HOST`, `MQTT_PORT` (`8883`), `MQTT_USERNAME`, `MQTT_PASSWORD`
   - `MQTT_DEVICE_USERNAME`, `MQTT_DEVICE_PASSWORD`
   - `SUPABASE_URL`, `SUPABASE_SECRET_KEY`

---

## 2. Installation des dépendances

Depuis le dossier `code/` :

```powershell
npm.cmd install
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r requirements-ai.txt
```

Pour un mode simulation/relecture seul sans dépendances IA :

```powershell
.\.venv\Scripts\python.exe -m pip install -r device/requirements.txt
```

---

## 3. Configuration Supabase et Broker EMQX

### Supabase
1. Exécuter `supabase/schema.sql` dans l'éditeur SQL du projet Supabase (crée les tables `iot_operators`, `devices`, `detections`, `commands`, `iot_allowlist`, la vue `detection_stats` et les politiques RLS).
2. Appliquer les migrations dans `supabase/migrations/` si le schéma initial existait déjà (`20261211193000_all_plate_categories.sql` étend les contraintes `plate_key` aux 22 formats tunisiens).
3. Créer le bucket privé `detections` (JPEG uniquement, limite 100 Ko).
4. Créer un compte opérateur autorisé :
   ```powershell
   npm.cmd run operator
   ```

### Broker MQTT (EMQX Cloud Serverless)
1. Créer deux comptes d'authentification dans EMQX (`backend` pour le worker, `device-pc01` pour l'objet Python) avec droits sur les topics `iotia/pc-01/#`.
2. Tester la connexion TLS (`8883`) et le routage bidirectionnel :
   ```powershell
   npm.cmd run broker
   ```

---

## 4. Lancement manuel des composants

Ouvrir trois terminaux dans `code/` :

1. **Worker Node.js (passerelle MQTT ↔ Supabase)** :
   ```powershell
   npm.cmd run worker
   ```
2. **Objet Python (inférence ou simulation de barrière)** :
   ```powershell
   .\.venv\Scripts\python.exe device/main.py --camera 0
   # Autres modes disponibles :
   .\.venv\Scripts\python.exe device/main.py --image C:\chemin\vehicule.jpg
   .\.venv\Scripts\python.exe device/main.py --simulate-receiver
   .\.venv\Scripts\python.exe device/main.py --replay <fichier.json>
   ```
3. **Tableau de bord Next.js** :
   ```powershell
   npm.cmd run dev
   ```
   Ouvrir `http://127.0.0.1:3000`. Pour générer et servir l'export statique (`out/`) :
   ```powershell
   npm.cmd run build
   npm.cmd run start
   ```

---

## 5. Tests et vérifications

```powershell
npm.cmd test   # Exécute tests/protocol.test.mjs (6 tests unitaires : protocole MQTT, horodatage, commandes et 22 catégories de plaques)
```

Les poids des modèles (`models/detector-v6.pt` et `models/reader-v7.pt`) sont exclus de Git ; leurs empreintes SHA-256 et archives d'origine sont documentées dans `device/recovery_manifest.json`.
