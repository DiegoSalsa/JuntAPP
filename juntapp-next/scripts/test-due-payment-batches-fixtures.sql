\set ON_ERROR_STOP on
\set junta_id '11111111-1111-4111-8111-111111111111'
\set household_id '22222222-2222-4222-8222-222222222222'
\set actor_id '33333333-3333-4333-8333-333333333333'
\set new_household_id '44444444-4444-4444-8444-444444444444'
\set neighbor_a_id '66666666-6666-4666-8666-666666666666'
\set inactive_neighbor_a_id '77777777-7777-4777-8777-777777777777'
\set dirigente_b_id '88888888-8888-4888-8888-888888888888'
\set junta_b_id '99999999-9999-4999-8999-999999999999'
\set neighbor_household_id 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
\set inactive_household_id 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
\set dirigente_b_household_id 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

-- Fixture writes are administrative and occur only in the disposable DB.
SELECT set_config('request.jwt.claim.role', 'service_role', false);

ALTER TABLE auth.users DISABLE TRIGGER USER;
INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data, aud, role, email_confirmed_at, created_at, updated_at)
VALUES (:'actor_id', 'due-test@example.invalid', '{"name":"Due Test"}', '{}', 'authenticated', 'authenticated', now(), now(), now())
ON CONFLICT (id) DO NOTHING;
ALTER TABLE auth.users ENABLE TRIGGER USER;

INSERT INTO public.juntas (id, name, slug, region, invite_code, monthly_due_amount, subscription_status)
VALUES (:'junta_id', 'Junta de Pruebas Cuotas', 'due-test-junta', 'Metropolitana', 'DUE123', 10000, 'authorized')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.households (id, junta_id, address, normalized_address, created_at)
VALUES (:'household_id', :'junta_id', 'Pasaje Prueba 123', 'pasaje prueba 123', now() - interval '2 months')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.profiles (id, name, rut, address, email, role, cuota_status, junta_id, household_id, membership_status, board_position)
VALUES (:'actor_id', 'Due Test', '99.999.991-1', 'Pasaje Prueba 123', 'due-test@example.invalid', 'dirigente', 'pendiente', :'junta_id', :'household_id', 'active', 'tesorero')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.households (id, junta_id, address, normalized_address, created_at)
VALUES (:'new_household_id', :'junta_id', 'Pasaje Nuevo 456', 'pasaje nuevo 456', date_trunc('month', CURRENT_DATE) + interval '14 days')
ON CONFLICT (id) DO NOTHING;
UPDATE public.profiles
SET junta_id=:'junta_id', household_id=:'household_id', role='dirigente', board_position='tesorero', membership_status='active', name='Due Test', rut='99.999.991-1', address='Pasaje Prueba 123', email='due-test@example.invalid'
WHERE id=:'actor_id';

ALTER TABLE auth.users DISABLE TRIGGER USER;
INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data, aud, role, email_confirmed_at, created_at, updated_at)
VALUES
  (:'neighbor_a_id', 'neighbor-a@example.invalid', '{"name":"Vecino A"}', '{}', 'authenticated', 'authenticated', now(), now(), now()),
  (:'inactive_neighbor_a_id', 'inactive-a@example.invalid', '{"name":"Vecino Inactivo A"}', '{}', 'authenticated', 'authenticated', now(), now(), now()),
  (:'dirigente_b_id', 'dirigente-b@example.invalid', '{"name":"Dirigente B"}', '{}', 'authenticated', 'authenticated', now(), now(), now())
ON CONFLICT (id) DO NOTHING;
ALTER TABLE auth.users ENABLE TRIGGER USER;

INSERT INTO public.juntas (id, name, slug, region, invite_code, monthly_due_amount, subscription_status)
VALUES (:'junta_b_id', 'Junta de Pruebas B', 'due-test-junta-b', 'Metropolitana', 'DUE999', 10000, 'authorized')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.households (id, junta_id, address, normalized_address, created_at)
VALUES
  (:'neighbor_household_id', :'junta_id', 'Pasaje Vecino A 10', 'pasaje vecino a 10', now() - interval '3 months'),
  (:'inactive_household_id', :'junta_id', 'Pasaje Vecino Inactivo 20', 'pasaje vecino inactivo 20', now() - interval '4 months'),
  (:'dirigente_b_household_id', :'junta_b_id', 'Pasaje Junta B 30', 'pasaje junta b 30', now() - interval '5 months')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.profiles (id, name, rut, address, email, role, cuota_status, junta_id, household_id, membership_status, board_position)
VALUES
  (:'neighbor_a_id', 'Vecino A', '99.999.992-1', 'Pasaje Vecino A 10', 'neighbor-a@example.invalid', 'vecino', 'pendiente', :'junta_id', :'neighbor_household_id', 'active', NULL),
  (:'inactive_neighbor_a_id', 'Vecino Inactivo A', '99.999.993-1', 'Pasaje Vecino Inactivo 20', 'inactive-a@example.invalid', 'vecino', 'pendiente', :'junta_id', :'inactive_household_id', 'inactive', NULL),
  (:'dirigente_b_id', 'Dirigente B', '99.999.994-1', 'Pasaje Junta B 30', 'dirigente-b@example.invalid', 'dirigente', 'pendiente', :'junta_b_id', :'dirigente_b_household_id', 'active', 'tesorero')
ON CONFLICT (id) DO UPDATE SET junta_id=excluded.junta_id, household_id=excluded.household_id, role=excluded.role, membership_status=excluded.membership_status, board_position=excluded.board_position;
-- Deliberately make the owner a vecino for the negative authorization case:
-- ownership alone must never grant roster or other-household history access.
RESET ROLE;
UPDATE public.juntas SET owner_id = :'neighbor_a_id' WHERE id = :'junta_id';
