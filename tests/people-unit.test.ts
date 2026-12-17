import { describe, expect, test } from "vitest";
import { groupFaces } from "../lib/server/people";

/** Unit vectors around a few "identities", with noise: a controlled check of the grouping rules. */
function synth(people: number, perPerson: number, noise: number, seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const unit = (v: Float32Array) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const centres = Array.from({ length: people }, () => unit(Float32Array.from({ length: 128 }, rnd)));
  const faces: { id: string; photoId: string; quality: number; who: number }[] = [];
  const m = new Float32Array(people * perPerson * 128);
  let i = 0;
  for (let p = 0; p < people; p++) for (let k = 0; k < perPerson; k++, i++) {
    m.set(unit(centres[p].map((x) => x + noise * rnd())), i * 128);
    faces.push({ id: `f${i}`, photoId: `photo-${p}-${k}`, quality: 0.5, who: p });
  }
  return { faces, m };
}

describe("grouping faces by person", () => {
  test("separates people cleanly when faces are clear", () => {
    const { faces, m } = synth(12, 8, 0.06);
    const groups = groupFaces(faces, m, 0.42);
    expect(groups).toHaveLength(12);
    for (const g of groups) expect(new Set(g.faces.map((f) => faces[Number(f.slice(1))].who)).size).toBe(1);
  });

  test("never puts two faces from the same photo in one group", () => {
    const { faces, m } = synth(1, 4, 0.01);
    faces[1].photoId = faces[0].photoId; // the "same person" twice in one photo (a mirror, a screen)
    const groups = groupFaces(faces, m, 0.42);
    for (const g of groups) expect(new Set(g.photoIds).size).toBe(g.faces.length);
    expect(groups).toHaveLength(2);
  });

  test("handles empty input and a single face", () => {
    expect(groupFaces([], new Float32Array(0), 0.42)).toEqual([]);
    const { faces, m } = synth(1, 1, 0);
    expect(groupFaces(faces, m, 0.42)).toEqual([{ id: "f0", faces: ["f0"], photoIds: ["photo-0-0"], quality: 0.5 }]);
  });

  test("groups 3,000 faces in reasonable time", () => {
    const { faces, m } = synth(300, 10, 0.06);
    const t = performance.now();
    const groups = groupFaces(faces, m, 0.42);
    const ms = performance.now() - t;
    console.log(`[people] 3000 faces grouped in ${Math.round(ms)} ms into ${groups.length} groups`);
    expect(groups).toHaveLength(300);
    expect(ms).toBeLessThan(20_000);
  });
});
