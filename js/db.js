// Photos are stored in IndexedDB as ArrayBuffers (more reliable than Blobs on older iOS).
// 'photos' holds the screen-sized image, 'thumbs' a small copy for the settings grid.

export const photoState = { ids: [], ver: 0 };
let dbPromise;

function open() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('nightstand', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('photos', { keyPath: 'id' });
      req.result.createObjectStore('thumbs', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const result = fn(...[].concat(stores).map((s) => tx.objectStore(s)));
    tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
  });
}

export async function loadPhotoIds() {
  const keys = await run('photos', 'readonly', (s) => s.getAllKeys());
  photoState.ids = keys.sort();
  photoState.ver++;
  return photoState.ids;
}

export const getPhoto = (id) => run('photos', 'readonly', (s) => s.get(id));
export const listThumbs = () => run('thumbs', 'readonly', (s) => s.getAll());

export async function addPhoto(photo, thumb) {
  await run(['photos', 'thumbs'], 'readwrite', (p, t) => { p.put(photo); t.put(thumb); });
  photoState.ids.push(photo.id);
  photoState.ver++;
}

export async function deletePhoto(id) {
  await run(['photos', 'thumbs'], 'readwrite', (p, t) => { p.delete(id); t.delete(id); });
  photoState.ids = photoState.ids.filter((x) => x !== id);
  photoState.ver++;
}

export async function clearPhotos() {
  await run(['photos', 'thumbs'], 'readwrite', (p, t) => { p.clear(); t.clear(); });
  photoState.ids = [];
  photoState.ver++;
}

// Shrinks a picked image to at most `max` pixels on its long edge and re-encodes it as JPEG.
export async function shrinkImage(file, max, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(`Couldn’t read ${file.name || 'that image'}`));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('Couldn’t convert the image');
    return { buf: await blob.arrayBuffer(), type: 'image/jpeg' };
  } finally {
    URL.revokeObjectURL(url);
  }
}
