import { datasetValue, type Dataset, type DatasetStatus } from '@mokie/shared';
import type { Repos } from '../db/repos.ts';
import type { StateStore } from '../state/store.ts';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class TestData {
  constructor(
    private repos: Repos,
    private state: StateStore,
  ) {}

  status(d: Dataset): DatasetStatus {
    const cur = this.state.get(d.target);
    return { ...d, status: cur === undefined ? 'notLoaded' : same(cur, datasetValue(d)) ? 'loaded' : 'modified' };
  }

  list(): DatasetStatus[] {
    return this.repos.listDatasets().map((d) => this.status(d));
  }

  /** Write the dataset into the state (overwriting what is at its target). */
  load(d: Dataset) {
    this.state.set(d.target, datasetValue(d));
  }

  /** Load several datasets in one state transaction. */
  loadMany(list: Dataset[]) {
    if (!list.length) return 0;
    this.state.batch(() => list.forEach((d) => this.load(d)));
    return list.length;
  }

  /** Datasets in use: not tied to a collection, or tied to an enabled one. */
  active(): Dataset[] {
    const enabled = new Set(this.repos.listCollections().filter((c) => c.enabled).map((c) => c.id));
    return this.repos.listDatasets().filter((d) => d.collectionId === null || enabled.has(d.collectionId));
  }

  loadOnStart() {
    return this.loadMany(this.active().filter((d) => d.loadOnStart));
  }

  loadCollection(collectionId: number) {
    return this.loadMany(this.repos.listDatasets().filter((d) => d.collectionId === collectionId));
  }
}
