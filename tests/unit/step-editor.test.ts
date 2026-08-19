/**
 * Task 9 — Step editor reducer tests.
 *
 * Pure reducer tests — no DOM, no storage, no async.
 *
 * Verifies:
 *  1. SET_STEPS replaces the step array.
 *  2. UPDATE_TITLE changes the title for the target step only.
 *  3. RESET_TITLE restores generatedTitle.
 *  4. BEGIN_EDIT_TITLE sets editingTitleId.
 *  5. END_EDIT_TITLE clears editingTitleId.
 *  6. DELETE_STEP removes the step, stores it as deletedStep, repacks order.
 *  7. UNDO_DELETE re-inserts the step at its original position; order stays dense.
 *  8. DELETE_STEP on a nonexistent id is a no-op.
 *  9. UNDO_DELETE when deletedStep is null is a no-op.
 * 10. MOVE_UP swaps the target step with the one above it.
 * 11. MOVE_UP on the first step is a no-op.
 * 12. MOVE_DOWN swaps the target step with the one below it.
 * 13. MOVE_DOWN on the last step is a no-op.
 * 14. REORDER produces the specified order.
 * 15. After arbitrary edit+delete+undo+reorder sequences, order is always dense.
 * 16. getOrderedIds returns ids in order.
 * 17. canUndo returns true iff deletedStep is non-null.
 */

import { describe, it, expect } from 'vitest';
import {
  initialEditorState,
  editorReducer,
  getOrderedIds,
  canUndo,
  type EditorState,
  type EditorAction,
} from '../../src/panel/step-editor.js';
import { DEFAULT_ANNOTATION } from '../../src/panel/annotate.js';
import type { Step } from '../../src/background/store.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeStep(id: string, order: number, title = `Step ${order + 1}`): Step {
  return {
    id,
    sessionId: 'sess',
    order,
    type: 'click',
    title,
    generatedTitle: `Generated ${order + 1}`,
    url: 'https://example.com',
    frameChain: [],
    bounds: { x: 0, y: 0, width: 100, height: 40 },
    viewport: { width: 1280, height: 800 },
    dpr: 1,
    captureScale: 1,
    imageKey: `key-${id}`,
    annotation: { ...DEFAULT_ANNOTATION },
    stale: false,
    redacted: false,
    createdAt: Date.now(),
  };
}

const S1 = makeStep('a', 0, 'First');
const S2 = makeStep('b', 1, 'Second');
const S3 = makeStep('c', 2, 'Third');

function threeSteps(): EditorState {
  return initialEditorState([S1, S2, S3]);
}

function dispatch(state: EditorState, action: EditorAction): EditorState {
  return editorReducer(state, action);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('editorReducer', () => {
  it('SET_STEPS replaces the step array', () => {
    const state = dispatch(threeSteps(), { type: 'SET_STEPS', steps: [S1] });
    expect(state.steps).toHaveLength(1);
    expect(state.steps[0]!.id).toBe('a');
  });

  it('UPDATE_TITLE changes the title for the target step only', () => {
    const state = dispatch(threeSteps(), {
      type: 'UPDATE_TITLE',
      id: 'b',
      title: 'New title',
    });
    expect(state.steps[0]!.title).toBe('First');
    expect(state.steps[1]!.title).toBe('New title');
    expect(state.steps[2]!.title).toBe('Third');
  });

  it('RESET_TITLE restores generatedTitle', () => {
    const edited = dispatch(threeSteps(), { type: 'UPDATE_TITLE', id: 'a', title: 'Edited' });
    const reset = dispatch(edited, { type: 'RESET_TITLE', id: 'a' });
    expect(reset.steps[0]!.title).toBe('Generated 1');
  });

  it('BEGIN_EDIT_TITLE sets editingTitleId', () => {
    const state = dispatch(threeSteps(), { type: 'BEGIN_EDIT_TITLE', id: 'b' });
    expect(state.editingTitleId).toBe('b');
  });

  it('END_EDIT_TITLE clears editingTitleId', () => {
    let state = dispatch(threeSteps(), { type: 'BEGIN_EDIT_TITLE', id: 'b' });
    state = dispatch(state, { type: 'END_EDIT_TITLE' });
    expect(state.editingTitleId).toBeNull();
  });

  describe('DELETE_STEP', () => {
    it('removes the step from the array', () => {
      const state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'b' });
      expect(state.steps.map((s) => s.id)).toEqual(['a', 'c']);
    });

    it('stores the deleted step', () => {
      const state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'b' });
      expect(state.deletedStep?.id).toBe('b');
    });

    it('repacks order to be dense after deletion', () => {
      const state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'b' });
      expect(state.steps.map((s) => s.order)).toEqual([0, 1]);
    });

    it('is a no-op for a nonexistent id', () => {
      const before = threeSteps();
      const after = dispatch(before, { type: 'DELETE_STEP', id: 'nonexistent' });
      expect(after.steps).toEqual(before.steps);
    });
  });

  describe('UNDO_DELETE', () => {
    it('re-inserts the deleted step at its original position', () => {
      let state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'b' });
      state = dispatch(state, { type: 'UNDO_DELETE' });
      expect(state.steps.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    });

    it('clears deletedStep after undo', () => {
      let state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'b' });
      state = dispatch(state, { type: 'UNDO_DELETE' });
      expect(state.deletedStep).toBeNull();
    });

    it('order is dense after undo', () => {
      let state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'b' });
      state = dispatch(state, { type: 'UNDO_DELETE' });
      expect(state.steps.map((s) => s.order)).toEqual([0, 1, 2]);
    });

    it('is a no-op when deletedStep is null', () => {
      const before = threeSteps();
      const after = dispatch(before, { type: 'UNDO_DELETE' });
      expect(after.steps).toEqual(before.steps);
    });
  });

  describe('MOVE_UP', () => {
    it('swaps the target step with the one above it', () => {
      const state = dispatch(threeSteps(), { type: 'MOVE_UP', id: 'b' });
      expect(state.steps.map((s) => s.id)).toEqual(['b', 'a', 'c']);
    });

    it('updates order fields after move', () => {
      const state = dispatch(threeSteps(), { type: 'MOVE_UP', id: 'b' });
      expect(state.steps.map((s) => s.order)).toEqual([0, 1, 2]);
    });

    it('is a no-op when already first', () => {
      const state = dispatch(threeSteps(), { type: 'MOVE_UP', id: 'a' });
      expect(state.steps.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    });
  });

  describe('MOVE_DOWN', () => {
    it('swaps the target step with the one below it', () => {
      const state = dispatch(threeSteps(), { type: 'MOVE_DOWN', id: 'b' });
      expect(state.steps.map((s) => s.id)).toEqual(['a', 'c', 'b']);
    });

    it('updates order fields after move', () => {
      const state = dispatch(threeSteps(), { type: 'MOVE_DOWN', id: 'b' });
      expect(state.steps.map((s) => s.order)).toEqual([0, 1, 2]);
    });

    it('is a no-op when already last', () => {
      const state = dispatch(threeSteps(), { type: 'MOVE_DOWN', id: 'c' });
      expect(state.steps.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    });
  });

  describe('REORDER', () => {
    it('reorders to the specified sequence', () => {
      const state = dispatch(threeSteps(), {
        type: 'REORDER',
        orderedIds: ['c', 'a', 'b'],
      });
      expect(state.steps.map((s) => s.id)).toEqual(['c', 'a', 'b']);
    });

    it('order fields are dense and 0-based after reorder', () => {
      const state = dispatch(threeSteps(), {
        type: 'REORDER',
        orderedIds: ['c', 'b', 'a'],
      });
      expect(state.steps.map((s) => s.order)).toEqual([0, 1, 2]);
    });
  });

  describe('order density invariant', () => {
    it('order is always dense after arbitrary operations', () => {
      let state = threeSteps();
      state = dispatch(state, { type: 'DELETE_STEP', id: 'a' });
      state = dispatch(state, { type: 'MOVE_DOWN', id: 'b' });
      state = dispatch(state, { type: 'UNDO_DELETE' });
      state = dispatch(state, { type: 'MOVE_UP', id: 'c' });

      for (let i = 0; i < state.steps.length; i++) {
        expect(state.steps[i]!.order).toBe(i);
      }
    });
  });
});

describe('getOrderedIds', () => {
  it('returns ids in order', () => {
    const state = threeSteps();
    expect(getOrderedIds(state)).toEqual(['a', 'b', 'c']);
  });
});

describe('canUndo', () => {
  it('returns false when nothing is deleted', () => {
    expect(canUndo(threeSteps())).toBe(false);
  });

  it('returns true after a deletion', () => {
    const state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'a' });
    expect(canUndo(state)).toBe(true);
  });

  it('returns false after undo', () => {
    let state = dispatch(threeSteps(), { type: 'DELETE_STEP', id: 'a' });
    state = dispatch(state, { type: 'UNDO_DELETE' });
    expect(canUndo(state)).toBe(false);
  });
});
