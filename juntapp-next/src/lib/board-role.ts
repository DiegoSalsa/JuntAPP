import { z } from 'zod';
import type { BoardPosition } from './types';

export type AssignableBoardPosition = Exclude<BoardPosition, 'presidente'>;

export const ASSIGNABLE_BOARD_POSITION_VALUES = ['secretario', 'tesorero', 'dirigente'] as const;

export const assignableBoardPositionSchema = z.enum(ASSIGNABLE_BOARD_POSITION_VALUES);

export const boardRoleUpdateSchema = z.object({
  boardPosition: assignableBoardPositionSchema.nullable(),
  juntaId: z.uuid().optional(),
});

export function coherentBoardFields(boardPosition: AssignableBoardPosition | null) {
  if (boardPosition === null) {
    return { role: 'vecino' as const, board_position: null };
  }
  return { role: 'dirigente' as const, board_position: boardPosition };
}

export function mapBoardRoleDbError(error: { code?: string; message?: string }) {
  if (error.code === '23505') return 'Ese cargo ya está ocupado en la junta.';
  return error.message || 'No fue posible actualizar el cargo.';
}
