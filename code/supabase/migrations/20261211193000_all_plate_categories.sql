-- Allow all 22 Tunisian plate categories alongside existing civilian series:number keys.
alter table public.detections drop constraint if exists detections_plate_key_check;
alter table public.detections add constraint detections_plate_key_check check (
  plate_key is null or plate_key ~ '^([0-9]{1,3}:[0-9]{1,4}|SOUS_DOUANE\|[0-9]{2}:[0-9]{2}-[0-9]{5}:76|CUSTOMS_FLEET\|(76-[0-9]{1,8}|[0-9]{1,8})|MINISTERIAL\|[0-9]{1,3}-[0-9]{1,8}|TRIAL\|[0-9]{1,6}:[0-9]{4}|(CMD|CD|MD|PAT|CC|MC)\|[0-9]{1,3}:[0-9]{1,4}|(RS|MILITARY|POLICE|NATIONAL_GUARD|CIVIL_PROTECTION|IT|DN|TRACTOR|AGRICULTURAL_EQUIPMENT|TRAILER|CONSTRUCTION)\|[0-9]{1,8})$'
);

alter table public.iot_allowlist drop constraint if exists iot_allowlist_plate_key_check;
alter table public.iot_allowlist add constraint iot_allowlist_plate_key_check check (
  plate_key ~ '^([0-9]{1,3}:[0-9]{1,4}|SOUS_DOUANE\|[0-9]{2}:[0-9]{2}-[0-9]{5}:76|CUSTOMS_FLEET\|(76-[0-9]{1,8}|[0-9]{1,8})|MINISTERIAL\|[0-9]{1,3}-[0-9]{1,8}|TRIAL\|[0-9]{1,6}:[0-9]{4}|(CMD|CD|MD|PAT|CC|MC)\|[0-9]{1,3}:[0-9]{1,4}|(RS|MILITARY|POLICE|NATIONAL_GUARD|CIVIL_PROTECTION|IT|DN|TRACTOR|AGRICULTURAL_EQUIPMENT|TRAILER|CONSTRUCTION)\|[0-9]{1,8})$'
);
