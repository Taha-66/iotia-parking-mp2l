-- Isolated authorization checks. ALL fixtures, including Auth rows, are rolled back.
begin;
insert into auth.users (id, email, aud, role) values
 ('00000000-0000-4000-8000-000000000001','iotia-operator-verification@example.invalid','authenticated','authenticated'),
 ('00000000-0000-4000-8000-000000000002','iotia-outsider-verification@example.invalid','authenticated','authenticated');
insert into public.iot_operators (user_id) values ('00000000-0000-4000-8000-000000000001');
insert into public.detections (event_id, device_id, label, confidence, detected_at, source) values
 ('00000000-0000-4000-8000-000000000003','pc-01','verification_fixture',0.5,now(),'simulation');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
begin
  if not public.is_iot_operator() then raise exception 'Approved operator was denied'; end if;
  if (select count(*) from public.devices) <> 2 then raise exception 'Operator cannot read devices'; end if;
  if (select count(*) from public.detection_stats where label='verification_fixture') <> 1 then raise exception 'Operator cannot read protected statistics'; end if;
  insert into public.iot_allowlist (plate_key,label,created_by) values ('999:9999','Temporary verification fixture',auth.uid());
  insert into public.commands (device_id,action,issued_by) values ('pc-01','OPEN_BARRIER',auth.uid());
  begin
    insert into public.detections (event_id,device_id,label,confidence,detected_at) values
      ('00000000-0000-4000-8000-000000000004','pc-01','forbidden',0.5,now());
    raise exception 'Operator unexpectedly wrote model evidence';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.commands set status='executed';
    raise exception 'Operator unexpectedly forged an acknowledgement';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.commands (device_id,action,issued_by,status,acked_at) values ('pc-01','OPEN_BARRIER',auth.uid(),'executed',now());
    raise exception 'Operator unexpectedly inserted an executed command';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$
begin
  if public.is_iot_operator() then raise exception 'Outsider was approved'; end if;
  if (select count(*) from public.devices) <> 0 then raise exception 'Outsider read devices'; end if;
  if (select count(*) from public.detection_stats) <> 0 then raise exception 'Statistics view bypassed RLS'; end if;
  begin
    insert into public.commands (device_id,action,issued_by) values ('pc-01','OPEN_BARRIER',auth.uid());
    raise exception 'Outsider queued a command';
  exception when insufficient_privilege then null;
  end;
end $$;
set local role anon;
do $$
begin
  begin
    perform 1 from public.detections;
    raise exception 'Anonymous user read model evidence';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
select 'authorization_checks_passed_and_fixtures_rolled_back' as result,
  (select count(*) from public.detections) as remaining_detections,
  (select count(*) from public.commands) as remaining_commands,
  (select count(*) from auth.users where email like 'iotia-%-verification@example.invalid') as remaining_test_users;
