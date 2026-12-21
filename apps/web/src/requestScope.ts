// One scope per signed-in session or selected channel. Expired callbacks
// cannot update a fresh view, even when its IDs match the previous one.
export function createRequestScope() {
  let generation = 0;
  return {
    track() {
      const started = generation;
      return () => generation === started;
    },
    invalidate() {
      generation++;
    },
  };
}
