import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  getStoreLinks,
  orderStoreLinks,
  storeLinksFromGame,
  summarizeStoreLinks,
} from './storeLinks.js'

const ALL_IDS = [167, 48, 169, 49, 508, 130, 6].map((id) => ({ id }))

function game(overrides = {}) {
  return {
    platforms: ALL_IDS,
    websites: [],
    external_games: [],
    ...overrides,
  }
}

function storesOf(rows) {
  return rows.map((row) => row.store)
}

describe('host classification', () => {
  it('keeps https URLs on a store host or its subdomain', () => {
    const rows = storeLinksFromGame(game({
      websites: [
        { url: 'https://store.playstation.com/en-us/concept/1' },
        { url: 'https://www.xbox.com/en-us/games/store/game/ABC' },
        { url: 'https://www.microsoft.com/en-us/p/game/ABC' },
        { url: 'https://www.nintendo.com/games/detail/game/' },
        { url: 'https://www.nintendo.co.uk/Games/game.html' },
        { url: 'https://store.steampowered.com/app/1' },
        { url: 'https://www.epicgames.com/store/en-US/p/game' },
        { url: 'https://store.epicgames.com/p/game' },
        { url: 'https://www.gog.com/game/game' },
        { url: 'https://gog.com/game/game' },
      ],
    }))
    // First valid URL wins, so microsoft.com does not replace xbox.com,
    // nintendo.co.uk does not replace nintendo.com, and store.epicgames.com
    // does not replace www.epicgames.com.
    assert.deepEqual(storesOf(rows), ['playstation', 'xbox', 'nintendo', 'steam', 'epic', 'gog'])
    assert.equal(rows.find((row) => row.store === 'xbox').url, 'https://www.xbox.com/en-us/games/store/game/ABC')
    assert.equal(rows.find((row) => row.store === 'nintendo').url, 'https://www.nintendo.com/games/detail/game/')
    assert.equal(rows.find((row) => row.store === 'epic').url, 'https://www.epicgames.com/store/en-US/p/game')
    assert.equal(rows.find((row) => row.store === 'gog').url, 'https://www.gog.com/game/game')
  })

  it('rejects lookalike hosts and non-https URLs', () => {
    const rows = storeLinksFromGame(game({
      websites: [
        { url: 'https://store.playstation.com.evil.io/en-us/product/1' },
        { url: 'https://evilstore.playstation.com/en-us/product/1' },
        { url: 'http://store.playstation.com/en-us/product/1' },
        { url: 'http://store.steampowered.com/app/1' },
        { url: 'https://notxbox.com/game' },
        { url: 'https://amazon.com/dp/B07SH3D6HT' },
        { url: 'https://en.wikipedia.org/wiki/Game' },
        { url: 'javascript:alert(1)' },
        { url: 'not a url' },
      ],
    }))
    assert.deepEqual(rows, [])
  })

  it('does not classify by IGDB type numbers', () => {
    const rows = storeLinksFromGame(game({
      websites: [{ url: 'https://en.wikipedia.org/wiki/Game', type: 13 }],
    }))
    assert.deepEqual(rows, [])
  })
})

describe('one row per store', () => {
  it('keeps the first valid URL and lets websites beat external_games', () => {
    const rows = storeLinksFromGame(game({
      websites: [
        { url: 'https://store.steampowered.com/app/111' },
        { url: 'https://store.steampowered.com/app/222' },
      ],
      external_games: [
        { url: 'https://store.steampowered.com/app/333', external_game_source: 1, uid: '444' },
      ],
    }))
    assert.equal(rows.length, 1)
    assert.equal(rows[0].url, 'https://store.steampowered.com/app/111')
    assert.equal(rows[0].name, 'Steam')
    assert.equal(rows[0].price, null)
    assert.equal(rows[0].regularPrice, null)
    assert.equal(rows[0].currency, null)
  })
})

describe('Steam uid fallback', () => {
  it('builds a Steam app URL from an all-digit uid when no Steam URL was kept', () => {
    const rows = storeLinksFromGame(game({
      platforms: [{ id: 6 }],
      external_games: [
        { external_game_source: 1, uid: '292030' },
        { external_game_source: 1, uid: 1245620, url: 'http://store.steampowered.com/app/1245620' },
      ],
    }))
    assert.equal(rows.length, 1)
    assert.equal(rows[0].store, 'steam')
    assert.equal(rows[0].url, 'https://store.steampowered.com/app/292030')
    assert.deepEqual(rows[0].platforms, ['PC'])
  })

  it('ignores a non-digit uid and a digit uid from another source', () => {
    const rows = storeLinksFromGame(game({
      external_games: [
        { external_game_source: 1, uid: '292030abc' },
        { external_game_source: 5, uid: '1207664663', url: 'https://not-a-store.example/game' },
      ],
    }))
    assert.deepEqual(rows, [])
  })
})

describe('platform mapping', () => {
  it('lists only the game\'s platform ids, newest first', () => {
    const rows = storeLinksFromGame(game({
      platforms: [{ id: 48 }, { id: 6 }, { id: 130 }, { id: 49 }],
      websites: [
        { url: 'https://store.playstation.com/en-us/concept/1' },
        { url: 'https://www.xbox.com/en-us/games/store/game/ABC' },
        { url: 'https://www.nintendo.com/games/detail/game/' },
        { url: 'https://store.steampowered.com/app/1' },
      ],
    }))
    assert.deepEqual(rows.find((row) => row.store === 'playstation').platforms, ['PS4'])
    assert.deepEqual(rows.find((row) => row.store === 'xbox').platforms, ['Xbox One'])
    assert.deepEqual(rows.find((row) => row.store === 'nintendo').platforms, ['Switch'])
    assert.deepEqual(rows.find((row) => row.store === 'steam').platforms, ['PC'])
  })

  it('keeps a store whose platforms are not on the game', () => {
    const rows = storeLinksFromGame(game({
      platforms: [{ id: 18 }],
      websites: [{ url: 'https://www.nintendo.com/games/detail/super-mario-bros-3ds/' }],
    }))
    assert.equal(rows.length, 1)
    assert.equal(rows[0].store, 'nintendo')
    assert.equal(rows[0].name, 'Nintendo eShop')
    assert.deepEqual(rows[0].platforms, [])
  })

  it('does not invent a platform the game does not list', () => {
    const rows = storeLinksFromGame(game({
      platforms: [{ id: 167 }],
      websites: [{ url: 'https://store.steampowered.com/app/1' }],
    }))
    assert.deepEqual(rows[0].platforms, [])
  })
})

describe('orderStoreLinks', () => {
  const rows = storeLinksFromGame(game({
    websites: [
      { url: 'https://store.playstation.com/en-us/concept/1' },
      { url: 'https://www.xbox.com/en-us/games/store/game/ABC' },
      { url: 'https://www.nintendo.com/games/detail/game/' },
      { url: 'https://store.steampowered.com/app/1' },
      { url: 'https://www.epicgames.com/store/en-US/p/game' },
      { url: 'https://www.gog.com/game/game' },
    ],
  }))

  it('puts PC stores first for [pc], still in base order', () => {
    assert.deepEqual(storesOf(orderStoreLinks(rows, ['pc'])), [
      'steam', 'epic', 'gog', 'playstation', 'xbox', 'nintendo',
    ])
  })

  it('puts PlayStation then Xbox first for [playstation, xbox]', () => {
    assert.deepEqual(storesOf(orderStoreLinks(rows, ['playstation', 'xbox'])), [
      'playstation', 'xbox', 'nintendo', 'steam', 'epic', 'gog',
    ])
  })

  it('keeps base order for an empty list, and mobile and retro match nothing', () => {
    const base = ['playstation', 'xbox', 'nintendo', 'steam', 'epic', 'gog']
    assert.deepEqual(storesOf(orderStoreLinks(rows, [])), base)
    assert.deepEqual(storesOf(orderStoreLinks(rows, ['mobile', 'retro'])), base)
    assert.deepEqual(storesOf(orderStoreLinks(rows, ['xbox', 'playstation'])), [
      'playstation', 'xbox', 'nintendo', 'steam', 'epic', 'gog',
    ])
  })
})

describe('summarizeStoreLinks', () => {
  it('counts rows and lists unique platform labels in row order', () => {
    const rows = storeLinksFromGame(game({
      websites: [
        { url: 'https://store.playstation.com/en-us/concept/1' },
        { url: 'https://www.xbox.com/en-us/games/store/game/ABC' },
        { url: 'https://store.steampowered.com/app/1' },
        { url: 'https://www.gog.com/game/game' },
      ],
    }))
    assert.deepEqual(summarizeStoreLinks(rows), {
      count: 4,
      platformLabels: ['PS5', 'PS4', 'Xbox Series X|S', 'Xbox One', 'PC'],
    })
  })

  it('summarizes an empty list', () => {
    assert.deepEqual(summarizeStoreLinks([]), { count: 0, platformLabels: [] })
    assert.deepEqual(summarizeStoreLinks(null), { count: 0, platformLabels: [] })
  })
})

describe('empty and malformed IGDB rows', () => {
  it('returns [] and does not throw', () => {
    assert.deepEqual(storeLinksFromGame(null), [])
    assert.deepEqual(storeLinksFromGame(undefined), [])
    assert.deepEqual(storeLinksFromGame({}), [])
    assert.deepEqual(storeLinksFromGame({ websites: null, external_games: null, platforms: null }), [])
    assert.deepEqual(storeLinksFromGame({
      websites: 'nope',
      external_games: [{ url: 12 }, { url: null }, null, 'steam'],
      platforms: [6, 'PC', { id: '6' }],
    }), [])
    assert.deepEqual(orderStoreLinks(null, null), [])
    assert.deepEqual(orderStoreLinks([{ store: 'nope', url: 'https://example.com' }], []), [])
  })
})

describe('getStoreLinks', () => {
  it('resolves a bad id to [] without calling IGDB', async () => {
    assert.deepEqual(await getStoreLinks(0), [])
    assert.deepEqual(await getStoreLinks(-4), [])
    assert.deepEqual(await getStoreLinks(1.5), [])
    assert.deepEqual(await getStoreLinks('1942abc'), [])
    assert.deepEqual(await getStoreLinks(null), [])
    assert.deepEqual(await getStoreLinks(''), [])
  })
})
