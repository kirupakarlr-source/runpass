import type { DataService } from './DataService.ts';
import { MockDataService } from './MockDataService.ts';
import { FirebaseDataService } from './FirebaseDataService.ts';

export const backend = import.meta.env.VITE_BACKEND === 'firebase' ? 'firebase' : 'mock';
export const data: DataService = backend === 'firebase' ? new FirebaseDataService() : new MockDataService();
export type { DataService } from './DataService.ts';
