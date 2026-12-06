// Dev-only sampling profiler: open the app with ?profile and read window.__prof after 20 s.
export function maybeProfile() {
  const P = (window as any).Profiler;
  if (!location.search.includes('profile') || !P) return;
  const prof = new P({ sampleInterval: 5, maxBufferSize: 400000 });
  setTimeout(async () => {
    const tr = await prof.stop();
    const name = (fi: number) => {
      const f = tr.frames[fi];
      const res = f.resourceId !== undefined ? tr.resources[f.resourceId].split('/').pop().split('?')[0] : '';
      return `${f.name || '(anon)'} ${res}:${f.line ?? ''}`;
    };
    const self = new Map<string, number>(), incl = new Map<string, number>();
    for (const s of tr.samples) {
      if (s.stackId === undefined) continue;
      let st = tr.stacks[s.stackId];
      self.set(name(st.frameId), (self.get(name(st.frameId)) || 0) + 1);
      const seen = new Set<string>();
      for (; st; st = st.parentId !== undefined ? tr.stacks[st.parentId] : null) {
        const n = name(st.frameId);
        if (!seen.has(n)) { seen.add(n); incl.set(n, (incl.get(n) || 0) + 1); }
      }
    }
    const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 30);
    (window as any).__prof = { samples: tr.samples.length, busy: tr.samples.filter((s: any) => s.stackId !== undefined).length, self: top(self), incl: top(incl) };
    console.log('[profile] done');
  }, 20000);
}
