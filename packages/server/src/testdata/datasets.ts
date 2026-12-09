import { datasetValue, type Dataset, type DatasetStatus } from '@mokie/shared';
import type { Repos } from '../db/repos.ts';
import type { StateStore } from '../state/store.ts';
import { TestObjects } from './objects.ts';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class TestData {
  /** typed test objects and their instances */
  readonly objects: TestObjects;

  constructor(
    private repos: Repos,
    private state: StateStore,
  ) {
    this.objects = new TestObjects(repos, state);
  }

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
    return this.repos.listDatasets().filter((d) => this.inUse(d.collectionId));
  }

  activeTypes() {
    return this.repos.listObjectTypes().filter((t) => this.inUse(t.collectionId));
  }

  private inUse(collectionId: number | null) {
    if (collectionId === null) return true;
    return this.repos.listCollections().some((c) => c.id === collectionId && c.enabled);
  }

  /** Restore every dataset and object type in use, in one state transaction. */
  loadAllActive() {
    const datasets = this.active();
    const types = this.activeTypes();
    this.state.batch(() => {
      datasets.forEach((d) => this.load(d));
      types.forEach((t) => this.objects.loadType(t));
    });
    return datasets.length + types.length;
  }

  loadOnStart() {
    const datasets = this.active().filter((d) => d.loadOnStart);
    const types = this.activeTypes().filter((t) => t.loadOnStart);
    this.state.batch(() => {
      datasets.forEach((d) => this.load(d));
      for (const t of types) {
        try {
          this.objects.loadType(t);
        } catch (e) {
          console.error(`mokie: dati di test "${t.name}" non caricati: ${(e as Error).message}`);
        }
      }
    });
    return datasets.length + types.length;
  }

  loadCollection(collectionId: number) {
    const datasets = this.repos.listDatasets().filter((d) => d.collectionId === collectionId);
    const types = this.repos.listObjectTypes().filter((t) => t.collectionId === collectionId);
    this.state.batch(() => {
      datasets.forEach((d) => this.load(d));
      types.forEach((t) => this.objects.loadType(t));
    });
    return datasets.length + types.length;
  }
}
