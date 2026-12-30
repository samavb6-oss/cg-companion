import assert from "node:assert/strict";
import test from "node:test";
import { createFullPageCapturePlan } from "../utils/full-page-capture.ts";

test("plans one viewport for a page smaller than the viewport", () => {
  const plan = createFullPageCapturePlan({
    documentWidth: 800, documentHeight: 600,
    viewportWidth: 1200, viewportHeight: 900, scale: 1,
  });
  assert.deepEqual(plan.tiles, [{ x: 0, y: 0 }]);
  assert.equal(plan.outputWidth, 800);
  assert.equal(plan.outputHeight, 600);
});

test("covers full width and height with a clamped final tile", () => {
  const plan = createFullPageCapturePlan({
    documentWidth: 1900, documentHeight: 1700,
    viewportWidth: 1000, viewportHeight: 900, scale: 2,
  });
  assert.deepEqual(plan.tiles, [
    { x: 0, y: 0 }, { x: 900, y: 0 },
    { x: 0, y: 800 }, { x: 900, y: 800 },
  ]);
  assert.equal(plan.outputWidth, 3800);
  assert.equal(plan.outputHeight, 3400);
});

test("rejects excessive canvas dimensions and pixel counts", () => {
  assert.throws(() => createFullPageCapturePlan({
    documentWidth: 5000, documentHeight: 1000,
    viewportWidth: 1000, viewportHeight: 800, scale: 2,
  }), /maximum dimension/);
  assert.throws(() => createFullPageCapturePlan({
    documentWidth: 5000, documentHeight: 5000,
    viewportWidth: 1000, viewportHeight: 800, scale: 1,
  }), /maximum 24,000,000 pixels/);
});

test("rejects excessive tile counts and invalid dimensions", () => {
  assert.throws(() => createFullPageCapturePlan({
    documentWidth: 5000, documentHeight: 2000,
    viewportWidth: 250, viewportHeight: 250, scale: 1,
  }), /too many screenshot tiles/);
  assert.throws(() => createFullPageCapturePlan({
    documentWidth: 0, documentHeight: 1000,
    viewportWidth: 1000, viewportHeight: 800, scale: 1,
  }), /documentWidth/);
});


test("supports independent horizontal and vertical screenshot scales", () => {
  const plan = createFullPageCapturePlan({
    documentWidth: 1200, documentHeight: 1800,
    viewportWidth: 1200, viewportHeight: 900,
    scale: 1, scaleY: 0.875,
  });
  assert.equal(plan.outputWidth, 1200);
  assert.equal(plan.outputHeight, 1575);
  assert.equal(plan.scaleY, 0.875);
  assert.deepEqual(plan.tiles, [{ x: 0, y: 0 }, { x: 0, y: 900 }]);
});
