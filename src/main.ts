import '@fontsource-variable/archivo/wdth.css';
import './ui/styles.css';
import type { ReleaseIndex, ReleaseManifest } from './lib/manifest';
import { Workflow, chipIdOf } from './workflow/machine';
import { IdbLibrary } from './lib/library-idb';
import { LibraryStore } from './lib/library-store';
import { storagePersistence } from './lib/persistence';
import { FavouritesHub } from './lib/favourites';
import { IdbFavouritesStore } from './lib/favourites-idb';
import { isAndroid, updiSerial } from './workflow/updi-serial';
import { browserPlatform, webUsb } from './workflow/usbasp-programmer';
import { offeredAdapter, openAdapter, type AdapterEnv } from './workflow/adapter';
import { CatalogView } from './ui/catalog-view';
import { WizardView } from './ui/wizard-view';
import { OverviewModel } from './ui/overview-model';
import { OverviewView } from './ui/overview-view';
import { FavouritesModel } from './ui/favourites-model';
import { FavouritesView } from './ui/favourites-view';
import { PAGE_BASE, catalogSource, loadIndex, loadManifest, releaseDir } from './lib/catalog-source';
import { html } from './ui/dom';
import { mountThemeControl } from './ui/theme';
import { mountExplainControl } from './ui/explain';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

mountThemeControl($('theme'));
mountExplainControl($('explain'));

const fake = import.meta.env.DEV ? (await import('./dev-fake')).fakeProgrammerFromUrl(location.search) : null;
// On Android the UPDI adapter is a CH340 reached over WebUSB (add-android-updi-webusb D1, D2).
const android = isAndroid();
const updiPorts = updiSerial();
const serialSupported = updiPorts !== null || fake !== null;
const usbSupported = webUsb() !== null;
// The device the user picks decides the protocol (add-isp-usbasp design D1).
const adapters: AdapterEnv = {
  serial: updiPorts,
  usb: webUsb(),
  platform: browserPlatform(),
};
// Backup library in IndexedDB, shared by the wizard and the overview (one store per page);
// a rejected open is reported by each view when it uses the library.
const persistence = storagePersistence();
// Favourite settings in a database of their own (add-favourite-settings D4), shared by the light
// editor and the favourites section; persistent storage is asked on the first save. The library's
// export carries them and its import replaces them (D7).
const favourites = new FavouritesHub(IdbFavouritesStore.open(indexedDB, persistence));
const library = new LibraryStore(IdbLibrary.open(), favourites);
// Development only: `?catalog=nolayout|nomatch|offline` makes lights unknown to the build match (src/dev-catalog.ts).
const catalogSrc = import.meta.env.DEV
  ? (await import('./dev-catalog')).devCatalog(catalogSource(PAGE_BASE), location.search)
  : catalogSource(PAGE_BASE);
const wf = new Workflow({
  programmer: fake ?? ((choice) => openAdapter(choice ?? 'auto', adapters)),
  loadHex: catalogSrc.hexImage,
  autoBackup: true,
  library,
  persistence,
  // Build match for the settings editor, across all ingested releases (add-eeprom-editor D4).
  catalog: catalogSrc,
  favourites,
});

function showError(message: string): void {
  wf.notify(message);
}

const wizard = new WizardView($('wizard'), wf, {
  serialSupported,
  usbSupported,
  android,
  platform: adapters.platform,
  onError: showError,
  grantedAdapter: fake ? undefined : () => offeredAdapter(adapters),
});
// Plugging a granted adapter in or out changes whether "connect" can skip the chooser.
for (const target of [adapters.usb, adapters.serial] as unknown as (EventTarget | null)[]) {
  target?.addEventListener?.('connect', () => void wizard.refreshGranted());
  target?.addEventListener?.('disconnect', () => void wizard.refreshGranted());
}

// Favourite settings: viewed and edited without a light and without Web Serial (add-favourite-settings D5).
const favouritesModel = new FavouritesModel(favourites);
new FavouritesView($('favourites-body'), favouritesModel, showError);
void favouritesModel.loadCombined(catalogSrc);

// Overview of all stored lights: works without a connection and without Web Serial.
const overview = new OverviewModel(library, persistence);
// Restoring a stored state writes through the workflow; progress and result show in the
// wizard frame, which brings them into view (rework-page-hierarchy D4/D7).
new OverviewView($('overview'), overview, { onRestore: (contentId) => wf.restoreState(contentId).catch((e) => showError((e as Error).message)) });
wf.subscribe((s) => {
  if (!s.device) return overview.setConnected(null);
  const id = s.identification;
  const suggestedName = id && (id.kind === 'identified' || id.kind === 'not-flashable') ? `${id.entry.modelNumber} ${id.entry.name}` : s.backup?.modelNumber ?? null;
  // After a failed ISP write the light stays linked to its pre-write model group (add-isp-flashing D4).
  overview.setConnected(s.recovery?.chipId ?? chipIdOf(s.device, s.backup?.modelNumber ?? null), {
    suggestedName,
    canRestore: !wf.busy() && ['ready', 'failed', 'verified'].includes(s.phase.name),
    current: s.library?.current ?? null,
  });
});

const catalog = new CatalogView($('catalog'), {
  onFlash(row) {
    const wizard = $('wizard');
    wizard.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (!row.entry) return;
    if (!wf.state.device || (!wf.state.backup && !wf.state.lockedPath)) {
      wf.notify(`To flash ${row.modelNumber} ${row.name}: connect the light and read the backup first. The page then offers the matching hex.`, 'info');
      return;
    }
    wf.select(row.entry);
  },
});

if (!serialSupported) {
  const note = $('browser-note');
  note.hidden = false;
  note.textContent = android
    ? 'Flashing on Android needs a browser with WebUSB (e.g. Chrome). The catalog and downloads work in this browser.'
    : 'In-browser flashing needs a browser with Web Serial (e.g. Chrome, Edge, recent Firefox). The catalog and downloads work in this browser.';
}

const manifests = new Map<string, ReleaseManifest>();

async function selectRelease(index: ReleaseIndex, tag: string): Promise<void> {
  const r = index.releases.find((x) => x.tag === tag)!;
  let m = manifests.get(tag);
  if (!m) {
    m = await loadManifest(r.manifest);
    manifests.set(tag, m);
  }
  catalog.setManifest(m);
  wf.setManifest(m);
  overview.setModels(m.entries);
  $('release-links').innerHTML = html`<a href="${m.source.release}">Release notes</a>
    <a href="${m.source.tree}">Source</a>
    <a href="${releaseDir(m)}/${m.source.license}">License (GPL-3.0)</a>`.html;
}

async function start(): Promise<void> {
  let index: ReleaseIndex;
  try {
    index = await loadIndex();
  } catch (e) {
    $('catalog').textContent = `The firmware catalog could not be loaded (${(e as Error).message}). Reload the page to try again.`;
    return;
  }
  if (index.releases.length === 0) {
    $('catalog').textContent = 'No release has been ingested yet.';
    return;
  }
  const sel = $<HTMLSelectElement>('release');
  // A selector only makes sense with a choice; with one release, show its tag as text.
  const several = index.releases.length > 1;
  sel.hidden = !several;
  $('release-tag').hidden = several;
  $('release-tag').textContent = `${index.releases[0].tag} (newest)`;
  sel.innerHTML = index.releases
    .map((r, i) => html`<option value="${r.tag}">${r.tag}${i === 0 ? ' (newest)' : ''}</option>`.html)
    .join('');
  sel.addEventListener('change', () => void selectRelease(index, sel.value).catch((e) => showError((e as Error).message)));
  await selectRelease(index, index.releases[0].tag);
}

void start();
