import type { Dictionary } from '../index';
import { common } from './common';

/** Every area's sentences. Loaded as one chunk, only when English is chosen. */
const en: Dictionary = { ...common };

export default en;
