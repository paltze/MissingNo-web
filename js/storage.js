// Local persistence: games, screenshots, battery saves and save states live in
// IndexedDB on this device. Nothing is uploaded.

const DB_NAME = 'missingno-web';
const DB_VERSION = 1;

const memory = {
  games: new Map(),
  pictures: new Map(),
  battery: new Map(),
  states: new Map(),
};
let db = null;
let opening = null;

function openDatabase() {
  if (db) return Promise.resolve(db);
  if (opening) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('games')) {
        database.createObjectStore('games', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('pictures')) {
        database.createObjectStore('pictures', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('battery')) {
        database.createObjectStore('battery', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('states')) {
        database.createObjectStore('states', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  }).then((database) => {
    db = database;
    opening = null;
    return db;
  });
  return opening;
}

function run(storeName, mode, action) {
  return openDatabase().then(
    (database) =>
      new Promise((resolve, reject) => {
        if (!database) {
          resolve(undefined);
          return;
        }
        let tx;
        try {
          tx = database.transaction(storeName, mode);
        } catch (error) {
          reject(error);
          return;
        }
        const store = tx.objectStore(storeName);
        let result;
        try {
          result = action(store);
        } catch (error) {
          reject(error);
          return;
        }
        tx.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

async function safe(storeName, mode, action, fallback) {
  try {
    const value = await run(storeName, mode, action);
    return value === undefined && !db ? fallback : value;
  } catch {
    return fallback;
  }
}

export async function listGames() {
  const games = await safe(
    'games',
    'readonly',
    (store) => store.getAll(),
    [...memory.games.values()]
  );
  const list = Array.isArray(games) ? games : [];
  return list.slice().sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
}

export async function getGame(id) {
  return safe('games', 'readonly', (store) => store.get(id), memory.games.get(id));
}

export async function putGame(game) {
  memory.games.set(game.id, game);
  await safe('games', 'readwrite', (store) => store.put(game), undefined);
}

export async function deleteGame(id) {
  memory.games.delete(id);
  memory.pictures.delete(id);
  await safe(
    'games',
    'readwrite',
    (store) => {
      store.delete(id);
      return undefined;
    },
    undefined
  );
  await safe(
    'pictures',
    'readwrite',
    (store) => {
      store.delete(id);
      return undefined;
    },
    undefined
  );
}

export async function getPicture(id) {
  const record = await safe(
    'pictures',
    'readonly',
    (store) => store.get(id),
    memory.pictures.get(id) ? { id, picture: memory.pictures.get(id) } : undefined
  );
  return record?.picture ?? null;
}

export async function putPicture(id, picture) {
  memory.pictures.set(id, picture);
  await safe('pictures', 'readwrite', (store) => store.put({ id, picture }), undefined);
}

export async function getBattery(id) {
  const record = await safe('battery', 'readonly', (store) => store.get(id), memory.battery.get(id) ? { id, data: memory.battery.get(id) } : undefined);
  return record?.data ?? null;
}

export async function putBattery(id, data) {
  memory.battery.set(id, data);
  await safe('battery', 'readwrite', (store) => store.put({ id, data }), undefined);
}

export async function getState(id, slot) {
  const key = `${id}:${slot}`;
  return safe('states', 'readonly', (store) => store.get(key), memory.states.get(key));
}

export async function putState(id, slot, state, picture, savedAt) {
  const key = `${id}:${slot}`;
  const record = { key, id, slot, state, picture, savedAt };
  memory.states.set(key, record);
  await safe('states', 'readwrite', (store) => store.put(record), undefined);
}
