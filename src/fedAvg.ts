type LocalUpdate = { w: number[]; b: number; samples: number };

export function aggregateFedAvg(updates: LocalUpdate[]) {
  if (!updates.length) throw new Error('FedAvg requires at least one local update');
  const size = updates[0].w.length;
  const samples = updates.reduce((total, update) => total + update.samples, 0);
  const weights = Array<number>(size).fill(0);
  let bias = 0;
  for (const update of updates) {
    if (update.w.length !== size || !Number.isSafeInteger(update.samples) || update.samples < 1
      || !Number.isFinite(update.b) || !update.w.every(Number.isFinite)) {
      throw new Error('Incompatible FedAvg update');
    }
    const share = update.samples / samples;
    bias += update.b * share;
    for (let i = 0; i < size; i++) weights[i] += update.w[i] * share;
  }
  return { weights, bias };
}
