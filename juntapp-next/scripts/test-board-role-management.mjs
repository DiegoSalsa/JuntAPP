import assert from 'node:assert/strict';
import { canManageTreasury } from '../src/lib/board.ts';
import { isJuntaTrialExpired, juntaHasActiveAccess } from '../src/lib/junta-billing.ts';
import {
  boardRoleUpdateSchema,
  coherentBoardFields,
  mapBoardRoleDbError,
} from '../src/lib/board-role.ts';

const juntaA = '11111111-1111-4111-8111-111111111111';

const president = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  junta_id: juntaA,
  role: 'dirigente',
  board_position: 'presidente',
};
const secretary = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  junta_id: juntaA,
  role: 'dirigente',
  board_position: 'secretario',
};
const treasurer = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  junta_id: juntaA,
  role: 'dirigente',
  board_position: 'tesorero',
};
const boardMember = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  junta_id: juntaA,
  role: 'dirigente',
  board_position: 'dirigente',
};
const neighbor = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  junta_id: juntaA,
  role: 'vecino',
  board_position: null,
};
assert.deepEqual([president, treasurer, secretary, boardMember, neighbor].map(canManageTreasury), [true, true, false, false, false]);
const now = new Date('2026-12-12T15:00:00Z');
const trial = { subscription_status: 'authorized', billing_mode: 'trial_then_subscription' };
for (const trial_ends_at of [null, undefined, 'invalid', '2026-12-12T15:00:00Z', '2026-12-12T14:59:59Z']) {
  assert.equal(juntaHasActiveAccess({ ...trial, trial_ends_at }, now), false);
}
assert.equal(juntaHasActiveAccess({ ...trial, trial_ends_at: '2026-12-12T15:00:01Z' }, now), true);
assert.equal(isJuntaTrialExpired({ ...trial, trial_ends_at: null }, now), false);
assert.equal(isJuntaTrialExpired({ ...trial, trial_ends_at: '2026-12-12T15:00:00Z' }, now), true);
assert.equal(juntaHasActiveAccess({ ...trial, billing_mode: 'complimentary' }, now), true);
assert.equal(juntaHasActiveAccess({ subscription_status: 'past_due', billing_mode: 'subscription' }, now), false);

assert.deepEqual(coherentBoardFields(null), { role: 'vecino', board_position: null }, '6. vecino => board_position NULL');
assert.deepEqual(coherentBoardFields('secretario'), { role: 'dirigente', board_position: 'secretario' }, '6. dirigente => board_position válido');
assert.deepEqual(coherentBoardFields('tesorero'), { role: 'dirigente', board_position: 'tesorero' });
assert.deepEqual(coherentBoardFields('dirigente'), { role: 'dirigente', board_position: 'dirigente' });

assert.equal(
  mapBoardRoleDbError({ code: '23505', message: 'duplicate key value violates unique constraint "one_secretary_per_junta"' }),
  'Ese cargo ya está ocupado en la junta.',
  '7. Secretario ocupado no expone el error PostgreSQL',
);
assert.equal(
  mapBoardRoleDbError({ code: '23505', message: 'duplicate key value violates unique constraint "one_treasurer_per_junta"' }),
  'Ese cargo ya está ocupado en la junta.',
  '8. Tesorero ocupado no expone el error PostgreSQL',
);

// Permission assignments and revocation are exercised against PostgreSQL and the live API.
assert.equal(boardRoleUpdateSchema.safeParse({ boardPosition: 'secretario' }).success, true);
assert.equal(boardRoleUpdateSchema.safeParse({ boardPosition: 'tesorero' }).success, true);
assert.equal(boardRoleUpdateSchema.safeParse({ boardPosition: 'dirigente' }).success, true);
assert.equal(boardRoleUpdateSchema.safeParse({ boardPosition: null }).success, true);
assert.equal(boardRoleUpdateSchema.safeParse({ boardPosition: 'presidente' }).success, false, 'Zod rechaza Presidencia');
assert.equal(boardRoleUpdateSchema.safeParse({}).success, false);

console.log('Board role management tests passed.');
