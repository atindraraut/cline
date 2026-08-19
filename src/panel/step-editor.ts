/**
 * Step editing state — pure reducer + action types.
 *
 * All mutable editing state lives here. The reducer is free of side-effects so
 * it can be unit-tested without a DOM or storage layer.
 *
 * Supported operations:
 *  - Edit title (inline, with reset-to-generated)
 *  - Delete with single-level undo
 *  - Reorder (move-up / move-down for keyboard accessibility)
 *  - Re-capture placeholder (triggers SW via message)
 *
 * The actual DB writes happen in the action creators that wrap the reducer.
 */

import type { Step } from '../background/store.js';

// ─── State ────────────────────────────────────────────────────────────────────

export interface EditorState {
  /** The live, ordered array of steps for the current session. */
  steps: Step[];
  /** The most recently deleted step (for undo). Only one level deep. */
  deletedStep: Step | null;
  /** id of the step currently being title-edited, or null. */
  editingTitleId: string | null;
}

export function initialEditorState(steps: Step[] = []): EditorState {
  return { steps, deletedStep: null, editingTitleId: null };
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export type EditorAction =
  | { type: 'SET_STEPS'; steps: Step[] }
  | { type: 'UPDATE_TITLE'; id: string; title: string }
  | { type: 'RESET_TITLE'; id: string }
  | { type: 'BEGIN_EDIT_TITLE'; id: string }
  | { type: 'END_EDIT_TITLE' }
  | { type: 'DELETE_STEP'; id: string }
  | { type: 'UNDO_DELETE' }
  | { type: 'MOVE_UP'; id: string }
  | { type: 'MOVE_DOWN'; id: string }
  | { type: 'REORDER'; orderedIds: string[] };

// ─── Reducer ─────────────────────────────────────────────────────────────────

export function editorReducer(
  state: EditorState,
  action: EditorAction,
): EditorState {
  switch (action.type) {
    case 'SET_STEPS':
      return { ...state, steps: action.steps };

    case 'UPDATE_TITLE': {
      const steps = state.steps.map((s) =>
        s.id === action.id ? { ...s, title: action.title } : s,
      );
      return { ...state, steps };
    }

    case 'RESET_TITLE': {
      const steps = state.steps.map((s) =>
        s.id === action.id ? { ...s, title: s.generatedTitle } : s,
      );
      return { ...state, steps };
    }

    case 'BEGIN_EDIT_TITLE':
      return { ...state, editingTitleId: action.id };

    case 'END_EDIT_TITLE':
      return { ...state, editingTitleId: null };

    case 'DELETE_STEP': {
      const target = state.steps.find((s) => s.id === action.id);
      if (!target) return state;
      const remaining = state.steps
        .filter((s) => s.id !== action.id)
        .map((s, i) => ({ ...s, order: i }));
      return { ...state, steps: remaining, deletedStep: target };
    }

    case 'UNDO_DELETE': {
      if (!state.deletedStep) return state;
      const deleted = state.deletedStep;
      // Re-insert at original position, clamped to current length.
      const insertAt = Math.min(deleted.order, state.steps.length);
      const newSteps = [...state.steps];
      newSteps.splice(insertAt, 0, deleted);
      const repacked = newSteps.map((s, i) => ({ ...s, order: i }));
      return { ...state, steps: repacked, deletedStep: null };
    }

    case 'MOVE_UP': {
      const idx = state.steps.findIndex((s) => s.id === action.id);
      if (idx <= 0) return state; // already first
      const steps = [...state.steps];
      [steps[idx - 1], steps[idx]] = [steps[idx]!, steps[idx - 1]!];
      const repacked = steps.map((s, i) => ({ ...s, order: i }));
      return { ...state, steps: repacked };
    }

    case 'MOVE_DOWN': {
      const idx = state.steps.findIndex((s) => s.id === action.id);
      if (idx === -1 || idx >= state.steps.length - 1) return state; // already last
      const steps = [...state.steps];
      [steps[idx], steps[idx + 1]] = [steps[idx + 1]!, steps[idx]!];
      const repacked = steps.map((s, i) => ({ ...s, order: i }));
      return { ...state, steps: repacked };
    }

    case 'REORDER': {
      const byId = new Map(state.steps.map((s) => [s.id, s]));
      const reordered = action.orderedIds
        .map((id) => byId.get(id))
        .filter((s): s is Step => s !== undefined)
        .map((s, i) => ({ ...s, order: i }));
      return { ...state, steps: reordered };
    }

    default:
      return state;
  }
}

// ─── Derived helpers ──────────────────────────────────────────────────────────

/** Return ordered step ids for a reorderSteps() call. */
export function getOrderedIds(state: EditorState): string[] {
  return state.steps.map((s) => s.id);
}

/** True if there is a deleted step available to undo. */
export function canUndo(state: EditorState): boolean {
  return state.deletedStep !== null;
}
