/**
 * `widget/v1/anduril-light.js` (add-embeddable-widget D2, D12): one ES module that defines
 * `<anduril-light>`. Within v1 changes are additive only.
 */
import { AndurilLightElement } from './element';

export { AndurilLightElement };
export { AndurilLightError, ERROR_CODES, type ErrorCode, type ReadResult, type WriteResult, type BackupHandover,
  type WriteEepromOptions, type WriteEepromResult, type LayoutMode } from '../core/session';

if (typeof customElements !== 'undefined' && !customElements.get('anduril-light')) {
  customElements.define('anduril-light', AndurilLightElement);
}
