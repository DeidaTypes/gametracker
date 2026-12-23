import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom'
import { HiX } from 'react-icons/hi'
import {
  SearchX,
  Building2,
  Users,
  PenLine,
  Layers,
  MessageCircleQuestion,
  WifiOff,
  WandSparkles,
  Swords,
  Crosshair,
  Compass,
  Castle,
  Ghost,
  Mountain,
  Puzzle,
  Flag,
  HandFist,
  Volleyball,
  Sprout,
} from 'lucide-react'
import { useAutoAnimateMotion } from '../hooks/useMotionPreference'
import { useSearch } from '../hooks/useSearch'
import SearchField from '../components/SearchField'
import { useDebounce } from '../hooks/useDebounce'
import {
  addRecent,
  removeRecent,
  clearRecents,
  useRecents,
} from '../utils/recentSearches'
import { shouldShowCount } from '../utils/formatSocialCount'
import { getGameNavStub } from '../utils/gameNavStub'
import { clearSearchSession, readSearchSession, writeSearchSession } from '../utils/searchSession'
import { getContinuePlayingGames } from '../services/libraryService'
import { getSizedImageUrl } from '../services/imageUtils'
import { searchReviewsByText } from '../services/reviewService'
import { searchUsers } from '../services/userService'
import { searchPublicLists } from '../services/listService'
import {
  followUser,
  unfollowUser,
  isFollowing as fetchIsFollowing,
  FOLLOW_CHANGED_EVENT,
} from '../services/followService'
import { useAuth } from '../contexts/AuthContext'
import { showToast } from '../components/Toast'
import PillTabs from '../components/PillTabs'
import CoverPlaceholder from '../components/explore/CoverPlaceholder'
import InlineErrorBanner from '../components/InlineErrorBanner'
import EmptyState from '../components/EmptyState'
import SharedCover from '../components/SharedCover'
import { SearchResultSkeletonList } from '../components/skeletons/SearchResultRowSkeleton'
import ReviewCard from '../components/ReviewCard'
import Avatar from '../components/Avatar'
import ListArt from '../components/ListArt'
import { resolveCover } from '../utils/listCover'
import ContentSwap from '../components/motion/ContentSwap'
import { APP_RESUMED_EVENT, isLongAbsence } from '../hooks/useAppResume'
import { hapticImpact } from '../utils/haptics'
import { useCachedResource } from '../hooks/useCachedResource'
import { qaSearch, qaSearchKey } from '../services/qaService'
import QaQuestionListRow from './qa/QaQuestionListRow'
import { formatRowMeta } from './qa/qaFormat'
import { isQaQuestionHidden, useQaHides } from './qa/qaHides'
import { useWarmTopQuestions } from './qa/qaCache'
import './qa/qa.css'
import './Search.css'

const TABS = [
  { id: 'all', label: 'All' },
  { id: 'games', label: 'Games' },
  { id: 'devs', label: 'Devs' },
  { id: 'users', label: 'Users' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'lists', label: 'Lists' },
]

// Always the last tab, for every account. Q&A is built in, so the tab strip
// never waits on a flag read and never changes length after first paint.
const QUESTIONS_TAB = { id: 'questions', label: 'Questions' }
const SEARCH_TABS = [...TABS, QUESTIONS_TAB]

// Submit-on-pause window. A term only counts as something the user
// actually searched — and so only earns a place in Recent Searches — once
// they have stopped typing for this long. Distinct from the 300ms search
// debounce that drives the results themselves.
const SUBMIT_AFTER_MS = 1500

// Single characters are almost always mid-word, so they never become a recent.
const MIN_RECENT_QUERY_LENGTH = 2

// Cobalt-system genre tiles — icon + name only, no cover photography or
// per-genre gradients. `accentVar` must be one of the three approved accent
// tokens (--accent / --accent-review / --accent-journal); no other hue may
// be introduced here, and orange/amber is retired app-wide.
const GENRE_CARDS = [
  { slug: 'rpg', name: 'RPG', Icon: WandSparkles, accentVar: '--accent-journal' },
  { slug: 'action', name: 'Action', Icon: Swords, accentVar: '--accent' },
  { slug: 'shooter', name: 'Shooter', Icon: Crosshair, accentVar: '--accent' },
  { slug: 'adventure', name: 'Adventure', Icon: Compass, accentVar: '--accent-review' },
  { slug: 'strategy', name: 'Strategy', Icon: Castle, accentVar: '--accent-review' },
  { slug: 'horror', name: 'Horror', Icon: Ghost, accentVar: '--accent-journal' },
  { slug: 'platformer', name: 'Platformer', Icon: Mountain, accentVar: '--accent' },
  { slug: 'puzzle', name: 'Puzzle', Icon: Puzzle, accentVar: '--accent-review' },
  { slug: 'racing', name: 'Racing', Icon: Flag, accentVar: '--accent-journal' },
  { slug: 'fighting', name: 'Fighting', Icon: HandFist, accentVar: '--accent' },
  { slug: 'sports', name: 'Sports', Icon: Volleyball, accentVar: '--accent-review' },
  { slug: 'indie', name: 'Indie', Icon: Sprout, accentVar: '--accent-journal' },
]

function GenreBrowseGrid({ onTapGenreCard }) {
  return (
    <div className="sp-genre-grid">
      {GENRE_CARDS.map((genre) => (
        <button
          key={genre.slug}
          className="sp-genre-tile"
          style={{ '--genre-tile-accent': `var(${genre.accentVar})` }}
          onClick={() => onTapGenreCard(genre.slug)}
          type="button"
        >
          <span className="sp-genre-tile__icon">
            <genre.Icon aria-hidden="true" size={18} strokeWidth={2} />
          </span>
          <span className="sp-genre-tile__name">{genre.name}</span>
        </button>
      ))}
    </div>
  )
}

function HighlightMatch({ text, query }) {
  if (!query || !text) return <>{text}</>
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx === -1) return <span className="sp-text-dim">{text}</span>
  return (
    <>
      <span className="sp-text-dim">{text.slice(0, idx)}</span>
      <span className="sp-text-match">{text.slice(idx, idx + query.length)}</span>
      <span className="sp-text-dim">{text.slice(idx + query.length)}</span>
    </>
  )
}

/* =============================================
   Shared "no results" state — Games / Devs / Users / All tabs
   ============================================= */

/**
 * Clean "no results" message + browse-by-genre nudge, shared by every
 * category tab so we never leave the user staring at a blank screen.
 */
function NoResultsState({ query, onTapGenreCard }) {
  return (
    <div className="sp-empty">
      <EmptyState
        icon={SearchX}
        title={`No results for "${query.trim()}".`}
        body="Check your spelling, or browse by genre below."
      />
      <div className="sp-section sp-empty-genres">
        <GenreBrowseGrid onTapGenreCard={onTapGenreCard} />
      </div>
    </div>
  )
}

/* =============================================
   Shared result-row primitives — reused by their own tab AND by the
   "All" tab's categorized preview, so the two never drift apart.
   ============================================= */

function GameResultRow({ game, query, focused, onTap }) {
  return (
    <button
      className={`sp-result-row sp-result-row--game${
        focused ? ' sp-result-row--focused' : ''
      }`}
      onClick={() => onTap(game)}
      type="button"
      role="option"
      aria-selected={focused}
    >
      <div className="sp-result-cover">
        {game.image ? (
          <SharedCover gameId={game.id} imageSrc={game.image}>
            <img
              src={getSizedImageUrl(game.image, 52)}
              alt=""
              className="sp-result-cover__img"
              loading="lazy"
            />
          </SharedCover>
        ) : (
          <CoverPlaceholder
            title={game.title}
            className="sp-result-cover__img"
          />
        )}
      </div>
      <div className="sp-result-info">
        <span className="sp-result-title">
          <HighlightMatch text={game.title} query={query} />
        </span>
        <span className="sp-result-meta">
          {[game.year, game.developer].filter(Boolean).join(' \u00B7 ')}
        </span>
      </div>
      <svg
        className="sp-result-chevron"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </button>
  )
}

function DevIcon() {
  return (
    <div className="sp-dev-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 21V7l7-4 7 4v14" />
        <path d="M3 21h18" />
        <path d="M9 9h1M9 13h1M14 9h1M14 13h1" />
        <path d="M9 21v-4h6v4" />
      </svg>
    </div>
  )
}

function DevResultRow({ dev, query, onTap }) {
  return (
    <button
      className="sp-result-row sp-result-row--dev"
      onClick={() => onTap(dev.name)}
      type="button"
      role="option"
      aria-selected={false}
    >
      <DevIcon />
      <div className="sp-result-info">
        <span className="sp-result-title">
          <HighlightMatch text={dev.name} query={query} />
        </span>
        <span className="sp-result-meta">
          {dev.count} {dev.count === 1 ? 'game' : 'games'}
        </span>
      </div>
      <svg
        className="sp-result-chevron"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </button>
  )
}

function UserResultRow({ user, onTapUser, currentUserId }) {
  const username = user.username || ''
  const displayName = user.display_name || ''
  return (
    <div className="sp-user-row">
      <button
        type="button"
        className="sp-user-row__main"
        onClick={() =>
          onTapUser({
            id: username || user.id,
            userId: user.id,
            username,
            displayName,
            avatarUrl: user.avatar_url || null,
          })
        }
      >
        <Avatar
          avatarUrl={user.avatar_url}
          name={displayName || username}
          seed={user.id}
          userId={user.id}
          size="md"
          className="sp-user-avatar"
        />
        <div className="sp-user-row__text">
          <span className="sp-user-row__username">
            {username || displayName || 'Unknown'}
          </span>
          {displayName && username && (
            <span className="sp-user-row__display">{displayName}</span>
          )}
        </div>
      </button>
      <FollowButton
        targetUserId={user.id}
        targetLabel={username || displayName || 'user'}
        currentUserId={currentUserId}
      />
    </div>
  )
}

/** Normalize a Supabase review row into the shape ReviewCard expects. */
function reviewRowToCard(row) {
  return {
    id: row.id,
    title: '',
    body: row.body || '',
    rating: parseFloat(row.rating) || 0,
    likeCount: 0,
    commentCount: 0,
    createdAt: row.created_at,
    author: {
      userId: row.user_id,
      username: row.users?.username || row.users?.display_name || 'someone',
      displayName: row.users?.display_name || 'Someone',
      // No avatar_url? Leave it null — ReviewCard already renders its own
      // local initials fallback rather than fetching one over the network.
      avatarUrl: row.users?.avatar_url || null,
      highestStreakMilestone: row.users?.highest_streak_milestone ?? null,
      plusActive: row.users?.plus_active === true,
    },
    game: {
      id: row.igdb_game_id,
      name: row.game_title || 'Untitled Game',
      developer: '',
      coverUrl: row.game_image || null,
    },
  }
}

/* =============================================
   Empty / recents row primitives
   ============================================= */

function RecentsHeader({ onClear }) {
  return (
    <div className="sp-recent-header">
      <h2
        className="sp-section-header sp-section-header--sm"
        style={{ margin: 0 }}
      >
        Recent Searches
      </h2>
      <button
        type="button"
        className="sp-recents-clear-x"
        onClick={() => {
          hapticImpact('Medium')
          onClear()
        }}
        aria-label="Clear all recent searches"
      >
        <HiX />
      </button>
    </div>
  )
}

function RemoveButton({ onClick, label }) {
  return (
    <button
      type="button"
      className="sp-recent-remove"
      onClick={(e) => {
        e.stopPropagation()
        hapticImpact('Medium')
        onClick()
      }}
      aria-label={label}
    >
      <HiX />
    </button>
  )
}

/* =============================================
   ALL TAB — categorized preview (Games / Devs / Users) shown under
   section headers. Reuses the exact same query results the dedicated
   Games/Devs/Users tabs use (see useSearch + searchUsers calls in the
   main component below) — typing once never fires duplicate requests.
   No empty-state of its own: with no query it falls back to the same
   Games-tab landing content (Continue/Trending/Recents + genre browse).
   ============================================= */

function AllTabResults({
  query,
  gameResults,
  gamesLoading,
  gamesError,
  usersRows,
  usersLoading,
  onTapGame,
  onTapDev,
  onTapUser,
  onRetry,
  currentUserId,
  onTapGenreCard,
}) {
  if (gamesError) {
    return (
      <div className="sp-section" style={{ marginTop: 16 }}>
        <InlineErrorBanner
          message="Search failed. Please try again."
          onRetry={onRetry}
        />
      </div>
    )
  }

  const previewGames = gameResults.games.slice(0, 3)
  const previewDevs = gameResults.developers.slice(0, 3)
  const previewUsers = usersRows.slice(0, 3)

  const noResults =
    !gamesLoading &&
    !usersLoading &&
    previewGames.length === 0 &&
    previewDevs.length === 0 &&
    previewUsers.length === 0

  if (noResults) {
    return <NoResultsState query={query} onTapGenreCard={onTapGenreCard} />
  }

  return (
    <div className="sp-results" role="listbox" aria-label="Search results">
      {(gamesLoading || previewGames.length > 0) && (
        <div className="sp-result-category">
          <h3 className="sp-result-category__header">Games</h3>
          {gamesLoading ? (
            <SearchResultSkeletonList count={3} />
          ) : (
            previewGames.map((game) => (
              <GameResultRow
                key={game.id}
                game={game}
                query={query.trim()}
                focused={false}
                onTap={onTapGame}
              />
            ))
          )}
        </div>
      )}

      {(gamesLoading || previewDevs.length > 0) && (
        <div className="sp-result-category">
          <h3 className="sp-result-category__header">Developers</h3>
          {gamesLoading ? (
            <SearchResultSkeletonList count={2} />
          ) : (
            previewDevs.map((dev) => (
              <DevResultRow key={dev.name} dev={dev} query={query.trim()} onTap={onTapDev} />
            ))
          )}
        </div>
      )}

      {(usersLoading || previewUsers.length > 0) && (
        <div className="sp-result-category">
          <h3 className="sp-result-category__header">Users</h3>
          {usersLoading ? (
            <SearchResultSkeletonList count={3} />
          ) : (
            previewUsers.map((u) => (
              <UserResultRow key={u.id} user={u} onTapUser={onTapUser} currentUserId={currentUserId} />
            ))
          )}
        </div>
      )}
    </div>
  )
}

/* =============================================
   GAMES TAB
   ============================================= */

function ContinuePlayingSection({ games, onTapGame }) {
  if (!games || games.length === 0) return null
  return (
    <section className="sp-section sp-section--carousel">
      <h2 className="sp-section-header">Continue where you left off</h2>
      <div className="sp-recent-cover-row">
        {games.map((item) => (
          <button
            key={item.id}
            type="button"
            className="sp-recent-cover sp-recent-cover--labeled"
            onClick={() =>
              onTapGame({
                id: item.id,
                title: item.title ?? item.name,
                image: item.image ?? item.coverUrl ?? null,
                year: item.year,
                developers: item.developers,
                developer: item.developer,
              })
            }
            aria-label={item.title ?? item.name ?? 'Game'}
          >
            {(item.image || item.coverUrl) ? (
              <SharedCover gameId={item.id} imageSrc={item.image ?? item.coverUrl}>
                <img
                  src={item.image ?? item.coverUrl}
                  alt=""
                  className="sp-recent-cover__img"
                  loading="lazy"
                />
              </SharedCover>
            ) : (
              <CoverPlaceholder
                title={item.title ?? item.name}
                className="sp-recent-cover__img"
              />
            )}
            <span className="sp-recent-cover__title">{item.title ?? item.name}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

/**
 * Recent Searches — the terms the user has actually searched, newest first.
 * Tapping one re-runs it rather than only refilling the field. Absent, not
 * empty, until there is something real to show.
 */
function RecentSearchesSection({ recents, onTapQuery, onRemoveQuery, onClearAll }) {
  if (!recents || recents.length === 0) return null
  return (
    <section className="sp-section">
      <RecentsHeader onClear={onClearAll} />
      <div className="sp-recent-stack">
        {recents.map((item) => (
          <div key={item.id} className="sp-recent-chip-row">
            <button
              type="button"
              className="sp-recent-chip"
              onClick={() => onTapQuery(item.query)}
            >
              {item.query}
            </button>
            <RemoveButton
              onClick={() => onRemoveQuery(item.id)}
              label={`Remove "${item.query}" from recent searches`}
            />
          </div>
        ))}
      </div>
    </section>
  )
}

/**
 * Shared "no query yet" landing content for both the All and Games tabs:
 * Continue where you left off, Browse by genre, then Recent Searches.
 *
 * There is deliberately no popularity rail here. The old "Trending this
 * week" section was sourced from IGDB's all-time popularity, so it showed
 * the same handful of evergreen titles every week regardless of what the
 * community was actually playing — a label the data could not back up.
 */
function SearchLandingEmpty({
  queryRecents,
  onClearQueries,
  onTapQuery,
  onRemoveQuery,
  onTapGame,
  continuePlaying,
  onTapGenreCard,
}) {
  return (
    <>
      <ContinuePlayingSection games={continuePlaying} onTapGame={onTapGame} />

      {/* Browse by Genre — Cobalt surfaces + icon, no gradients. */}
      <section className="sp-section">
        <h2 className="sp-section-header">Browse by genre</h2>
        <GenreBrowseGrid onTapGenreCard={onTapGenreCard} />
      </section>

      <RecentSearchesSection
        recents={queryRecents}
        onTapQuery={onTapQuery}
        onRemoveQuery={onRemoveQuery}
        onClearAll={onClearQueries}
      />
    </>
  )
}

function GamesTabResults({
  query,
  results,
  isLoading,
  error,
  focusedIndex,
  onTapGame,
  onTapGenre,
  onRetry,
  noResults,
  onTapGenreCard,
  gamesResultsRef,
  parsedFilters,
}) {
  if (isLoading) return <SearchResultSkeletonList count={8} />
  if (error) {
    return (
      <div className="sp-section" style={{ marginTop: 16 }}>
        <InlineErrorBanner
          message="Search failed. Please try again."
          onRetry={onRetry}
        />
      </div>
    )
  }
  if (noResults) {
    return <NoResultsState query={query} onTapGenreCard={onTapGenreCard} />
  }

  return (
    <div className="sp-results" role="listbox" aria-label="Search results">
      {parsedFilters && parsedFilters.length > 0 && (
        <div className="sp-active-filters" aria-label="Active filters">
          {parsedFilters.map((label) => (
            <span key={label} className="sp-filter-chip">{label}</span>
          ))}
        </div>
      )}

      {results.genres.length > 0 && (
        <div className="sp-result-category">
          <h3 className="sp-result-category__header">Genres</h3>
          <div className="sp-genre-pills">
            {results.genres.map((genre) => (
              <button
                key={genre.key}
                className="sp-genre-pill"
                onClick={() => onTapGenre(genre.key)}
                type="button"
                role="option"
                aria-selected={false}
              >
                <HighlightMatch text={genre.label} query={query.trim()} />
              </button>
            ))}
          </div>
        </div>
      )}

      {results.games.length > 0 && (
        <div className="sp-result-category">
          <h3 className="sp-result-category__header">Games</h3>
          <div ref={gamesResultsRef}>
            {results.games.map((game, i) => (
              <GameResultRow
                key={game.id}
                game={game}
                query={query.trim()}
                focused={focusedIndex === i}
                onTap={onTapGame}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/* =============================================
   DEVS TAB
   ============================================= */

/* Every per-tab "no query yet" state below falls back to an EmptyState that
   says what this tab searches, rather than returning null — the Games/All
   tabs have Trending + Browse by genre to fill the space, but these four
   have nothing global to show and left the screen blank under the tab bar
   for anyone without search history (i.e. every new account). */
function DevsTabEmpty({ recents, onClearAll, onTapDev, onRemoveDev }) {
  if (!recents || recents.length === 0) {
    return (
      <div className="sp-section">
        <EmptyState
          icon={Building2}
          size="compact"
          title="Search a studio."
          body="Look up a developer or publisher to see everything they've made."
        />
      </div>
    )
  }
  return (
    <section className="sp-section">
      <RecentsHeader onClear={onClearAll} />
      <div className="sp-recent-stack">
        {recents.map((item) => (
          <div key={item.id} className="sp-user-row">
            <button
              type="button"
              className="sp-user-row__main"
              onClick={() => onTapDev(item.name)}
            >
              <DevIcon />
              <div className="sp-user-row__text">
                <span className="sp-user-row__username">{item.name}</span>
              </div>
            </button>
            <RemoveButton
              onClick={() => onRemoveDev(item.id)}
              label={`Remove ${item.name} from recent searches`}
            />
          </div>
        ))}
      </div>
    </section>
  )
}

function DevsTabResults({ query, developers, isLoading, error, onTapDev, onRetry, noResults, onTapGenreCard }) {
  if (isLoading) return <SearchResultSkeletonList count={6} />
  if (error) {
    return (
      <div className="sp-section" style={{ marginTop: 16 }}>
        <InlineErrorBanner
          message="Search failed. Please try again."
          onRetry={onRetry}
        />
      </div>
    )
  }
  if (noResults) {
    return <NoResultsState query={query} onTapGenreCard={onTapGenreCard} />
  }
  return (
    <div className="sp-results" role="listbox" aria-label="Developer results">
      <div className="sp-result-category">
        {developers.map((dev) => (
          <DevResultRow key={dev.name} dev={dev} query={query.trim()} onTap={onTapDev} />
        ))}
      </div>
    </div>
  )
}

/* =============================================
   REVIEWS TAB
   ============================================= */

function ReviewsTabEmpty({ recents, onClearAll, onTapChip, onRemoveChip }) {
  if (!recents || recents.length === 0) {
    return (
      <div className="sp-section">
        <EmptyState
          icon={PenLine}
          size="compact"
          title="Read what people wrote."
          body="Search a game or a phrase to pull up reviews."
        />
      </div>
    )
  }
  return (
    <section className="sp-section">
      <RecentsHeader onClear={onClearAll} />
      <div className="sp-recent-stack">
        {recents.map((item) => (
          <div key={item.id} className="sp-recent-chip-row">
            <button
              type="button"
              className="sp-recent-chip"
              onClick={() => onTapChip(item.query)}
            >
              {item.query}
            </button>
            <RemoveButton
              onClick={() => onRemoveChip(item.id)}
              label={`Remove "${item.query}" from recent searches`}
            />
          </div>
        ))}
      </div>
    </section>
  )
}

function ReviewsTabResults({ rows, isLoading }) {
  if (isLoading) {
    return (
      <div className="sp-section">
        <SearchResultSkeletonList count={4} />
      </div>
    )
  }
  if (!rows || rows.length === 0) {
    return (
      <div className="sp-section">
        <EmptyState
          icon={SearchX}
          size="compact"
          title="No reviews match this search."
          body="Try a different search term."
        />
      </div>
    )
  }
  return (
    <div className="sp-section sp-reviews-results">
      {rows.map((row) => (
        <ReviewCard key={row.id} review={reviewRowToCard(row)} variant="compact" />
      ))}
    </div>
  )
}

/* =============================================
   USERS TAB
   ============================================= */

/**
 * Inline Follow / Following toggle used by the Users tab rows. Owns
 * its own `isFollowing` lookup on mount + listens to the global
 * FOLLOW_CHANGED_EVENT so a follow triggered from another surface
 * (eg. Profile screen) keeps these rows in sync.
 *
 * Optimistic update + toast rollback on failure mirrors the Profile
 * Follow button — same UX contract.
 */
function FollowButton({ targetUserId, targetLabel, currentUserId }) {
  const [following, setFollowing] = useState(false)
  const [pending, setPending] = useState(false)
  const [resolved, setResolved] = useState(false)

  const isSelf = currentUserId && targetUserId && currentUserId === targetUserId

  useEffect(() => {
    if (!targetUserId || !currentUserId || isSelf) {
      setFollowing(false)
      setResolved(true)
      return
    }
    let cancelled = false
    setResolved(false)
    fetchIsFollowing(targetUserId)
      .then((value) => {
        if (!cancelled) setFollowing(value)
      })
      .finally(() => {
        if (!cancelled) setResolved(true)
      })
    return () => {
      cancelled = true
    }
  }, [targetUserId, currentUserId, isSelf])

  // Sync with cross-surface follow events so Profile <-> Search rows
  // stay consistent without prop drilling.
  useEffect(() => {
    function handleChange(e) {
      if (!e?.detail) return
      const { followeeId, following: newState } = e.detail
      if (followeeId === targetUserId) {
        setFollowing(!!newState)
      }
    }
    window.addEventListener(FOLLOW_CHANGED_EVENT, handleChange)
    return () => {
      window.removeEventListener(FOLLOW_CHANGED_EVENT, handleChange)
    }
  }, [targetUserId])

  const handleClick = useCallback(
    async (e) => {
      e.stopPropagation()
      if (!targetUserId || !currentUserId || isSelf || pending) return
      const wasFollowing = following
      hapticImpact('Light')
      setFollowing(!wasFollowing)
      setPending(true)
      try {
        if (wasFollowing) {
          await unfollowUser(targetUserId)
        } else {
          await followUser(targetUserId)
        }
      } catch (err) {
        setFollowing(wasFollowing)
        console.error('[search] follow toggle failed:', err)
        showToast(
          "Couldn't update follow status",
          'error',
          4000,
          { label: 'Retry', onClick: () => handleClick(e) },
          null,
          { sub: err?.message || 'Try again' }
        )
      } finally {
        setPending(false)
      }
    },
    [targetUserId, currentUserId, isSelf, pending, following]
  )

  if (isSelf) return null

  return (
    <button
      type="button"
      className={`sp-user-row__follow${
        following ? ' sp-user-row__follow--following' : ''
      }`}
      onClick={handleClick}
      disabled={!resolved || pending || !currentUserId}
      aria-pressed={following}
      aria-label={following ? `Unfollow ${targetLabel}` : `Follow ${targetLabel}`}
    >
      {following ? 'Following' : 'Follow'}
    </button>
  )
}

function UsersTabEmpty({ recents, onClearAll, onTapUser, onRemoveUser }) {
  if (!recents || recents.length === 0) {
    return (
      <div className="sp-section">
        <EmptyState
          icon={Users}
          size="compact"
          title="Find your people."
          body="Search a username to see what they're playing."
        />
      </div>
    )
  }
  return (
    <section className="sp-section">
      <RecentsHeader onClear={onClearAll} />
      <div className="sp-recent-stack">
        {recents.map((item) => (
          <div key={item.id} className="sp-user-row">
            <button
              type="button"
              className="sp-user-row__main"
              onClick={() => onTapUser(item)}
            >
              <Avatar
                avatarUrl={item.avatarUrl}
                name={item.displayName || item.username}
                seed={item.id}
                userId={item.userId}
                size="md"
                className="sp-user-avatar"
              />
              <div className="sp-user-row__text">
                <span className="sp-user-row__username">{item.username}</span>
                {item.displayName && (
                  <span className="sp-user-row__display">{item.displayName}</span>
                )}
              </div>
            </button>
            <RemoveButton
              onClick={() => onRemoveUser(item.id)}
              label={`Remove ${item.username} from recent searches`}
            />
          </div>
        ))}
      </div>
    </section>
  )
}

function UsersTabResults({ query, rows, isLoading, onTapUser, currentUserId, onTapGenreCard }) {
  if (isLoading) {
    return (
      <div className="sp-section">
        <SearchResultSkeletonList count={5} />
      </div>
    )
  }
  if (!rows || rows.length === 0) {
    return <NoResultsState query={query} onTapGenreCard={onTapGenreCard} />
  }
  return (
    <div className="sp-section sp-recent-stack">
      {rows.map((u) => (
        <UserResultRow key={u.id} user={u} onTapUser={onTapUser} currentUserId={currentUserId} />
      ))}
    </div>
  )
}

/* =============================================
   LISTS TAB
   ============================================= */

function ListRow({ list, onTap, onRemove, removeLabel }) {
  return (
    <article className="sp-list-row">
      <button
        type="button"
        className="sp-list-row__main"
        onClick={() => onTap(list)}
      >
        <ListArt list={list} size={64} className="sp-list-row__art" />
        <div className="sp-list-row__body">
          <h3 className="sp-list-row__title">{list.name}</h3>
          {list.description && (
            <p className="sp-list-row__desc">{list.description}</p>
          )}
          <div className="sp-list-row__author">
            <Avatar
              avatarUrl={list.author?.avatarUrl}
              name={list.author?.displayName || list.author?.username}
              seed={list.author?.id}
              userId={list.author?.id}
              size="xs"
            />
            <span className="sp-list-row__author-name">
              {list.author?.username ||
                list.author?.displayName ||
                'Unknown'}
            </span>
          </div>
          <div className="sp-list-row__meta">
            <span className="sp-list-row__meta-item">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
              {shouldShowCount(list.likeCount) && list.likeCount}
            </span>
            <span className="sp-list-row__meta-item">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              {shouldShowCount(list.commentCount) && list.commentCount}
            </span>
            <span className="sp-list-row__meta-item sp-list-row__share">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            </span>
          </div>
        </div>
      </button>
      {onRemove && (
        <RemoveButton onClick={onRemove} label={removeLabel} />
      )}
    </article>
  )
}

function ListsTabEmpty({ recents, onClearAll, onTapList, onRemoveList }) {
  if (!recents || recents.length === 0) {
    return (
      <div className="sp-section">
        <EmptyState
          icon={Layers}
          size="compact"
          title="Find a list to play through."
          body="Search for themed collections — cozy games, RPGs, anything."
        />
      </div>
    )
  }
  return (
    <section className="sp-section">
      <RecentsHeader onClear={onClearAll} />
      <div className="sp-recent-stack">
        {recents.map((item) => (
          <ListRow
            key={item.id}
            list={item}
            onTap={onTapList}
            onRemove={() => onRemoveList(item.id)}
            removeLabel={`Remove ${item.name} from recent searches`}
          />
        ))}
      </div>
    </section>
  )
}

function ListsTabResults({ rows, isLoading, onTapList }) {
  if (isLoading) {
    return (
      <div className="sp-section">
        <SearchResultSkeletonList count={4} />
      </div>
    )
  }
  if (!rows || rows.length === 0) {
    return (
      <div className="sp-section">
        <EmptyState icon={SearchX} size="compact" title="No lists found." body="Try a different search term." />
      </div>
    )
  }
  return (
    <div className="sp-section sp-recent-stack">
      {rows.map((list) => (
        <ListRow
          key={list.id}
          list={list}
          onTap={onTapList}
        />
      ))}
    </div>
  )
}


/* =============================================
   QUESTIONS TAB (flag-gated)
   ============================================= */

function QuestionsTabEmpty() {
  return (
    <div className="sp-section">
      <EmptyState
        icon={MessageCircleQuestion}
        size="compact"
        title="Find an answer."
        body="Search a game, a boss or a puzzle to pull up questions players have asked."
      />
    </div>
  )
}

function QuestionsTabResults({ rows, query, isLoading, error, onRetry }) {
  if (isLoading) {
    return (
      <div className="sp-section">
        <SearchResultSkeletonList count={4} />
      </div>
    )
  }
  if (rows.length === 0) {
    if (error) {
      return (
        <div className="sp-section">
          <EmptyState
            icon={WifiOff}
            size="compact"
            title="Couldn't load questions."
            body="Check your connection and try again."
            cta="Try again"
            ctaVariant="secondary"
            onCta={onRetry}
          />
        </div>
      )
    }
    return (
      <div className="sp-section">
        <EmptyState
          icon={SearchX}
          size="compact"
          title="No questions match this search."
          body="Try a different search term."
        />
      </div>
    )
  }
  return (
    <div className="sp-section">
      <div className="qa-group">
        {rows.map((item, index) => (
          <div key={item.id}>
            {index > 0 ? <div className="qa-hair qa-hair--full" /> : null}
            <QaQuestionListRow
              item={item}
              query={query}
              showCover
              showAge
              meta={[item.game_title, formatRowMeta(item)].filter(Boolean).join(' \u00b7 ')}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

/* =============================================
   MAIN COMPONENT
   ============================================= */

function Search() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { user } = useAuth()
  const currentUserId = user?.id || null
  const inputRef = useRef(null)
  const scrollRef = useRef(null)
  const blurTimerRef = useRef(null)
  const submitTimerRef = useRef(null)
  // One read per mount. A saved history entry wins over ?q=; a new entry is null.
  const restoredRef = useRef(undefined)
  if (restoredRef.current === undefined) {
    restoredRef.current = readSearchSession(location.key)
  }
  const restored = restoredRef.current
  const pendingScrollRef = useRef(restored?.scrollTop || 0)
  const [activeTab, setActiveTab] = useState(restored?.activeTab || 'all')
  // Entry points that already know what the user is looking for (the desktop
  // TopNav field, a shared /search?q= link) hand the term over in the URL.
  const [query, setQuery] = useState(restored ? restored.query : (searchParams.get('q') || ''))
  const [isFocused, setIsFocused] = useState(false)
  const [hasScrolled, setHasScrolled] = useState(false)
  const [focusedIndex, setFocusedIndex] = useState(-1)

  const [gamesResultsRef] = useAutoAnimateMotion()

  const trimmedQuery = query.trim()
  const hasQuery = trimmedQuery.length > 0
  const debouncedQuery = useDebounce(trimmedQuery, 300)
  // An empty field must win immediately. Otherwise the 300ms debounce
  // keeps serving the previous term and a late Reviews/Users/Lists
  // response can repopulate the list after the user tapped ✕.
  const committedQuery = hasQuery ? debouncedQuery : ''

  // Per-tab recents (live across this and any other Search-mounted view).
  const queryRecents = useRecents('queries')
  const devsRecents = useRecents('devs')
  const reviewsRecents = useRecents('reviews')
  const usersRecents = useRecents('users')
  const listsRecents = useRecents('lists')

  // Games/Devs/All all read from the same useSearch call (one IGDB request
  // per query, not three) — Sprint 1 P4's developer routing still flows
  // through here, just surfaced on its own tab now instead of inline.
  const gameSearchActive = activeTab === 'all' || activeTab === 'games' || activeTab === 'devs'
  const { results: gameResults, isLoading: gamesLoading, error: gamesError, parsedFilters } =
    useSearch(gameSearchActive ? query : '')

  // Pre-type suggestion: "continue" from the local library.
  const [continuePlaying, setContinuePlaying] = useState([])

  // Bumped on resume and threaded through the dependency array of every fetch
  // on this page. The WebView isn't remounted when the app returns to the
  // foreground, so these effects are the only thing standing between the user
  // and the suggestions/results they left behind — including a request that was
  // still in flight when the OS tore the socket down.
  const [resumeKey, setResumeKey] = useState(0)
  // Set by the resume listener, read by the tab fetches below, cleared after them.
  const resumeQuietRef = useRef(false)
  const reviewsLoadingRef = useRef(false)
  const usersLoadingRef = useRef(false)
  const listsLoadingRef = useRef(false)
  useEffect(() => {
    const onResume = (e) => {
      const inFlight =
        reviewsLoadingRef.current || usersLoadingRef.current || listsLoadingRef.current
      // An in-flight tab search dies with the socket. Retry that one even on
      // a short return; never raise a fresh skeleton over rows already shown.
      if (!isLongAbsence(e) && !inFlight) return
      resumeQuietRef.current = true
      setResumeKey((k) => k + 1)
    }
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => window.removeEventListener(APP_RESUMED_EVENT, onResume)
  }, [])

  // Load once on mount — reads straight from the local library, no network.
  useEffect(() => {
    setContinuePlaying(getContinuePlayingGames(5))
  }, [resumeKey])

  // Games tab now shows only games + genre pills (developers moved to
  // their own tab), so "no results" for Games no longer factors devs in.
  const noGameResults =
    activeTab === 'games' &&
    hasQuery &&
    !gamesLoading &&
    !gamesError &&
    gameResults.games.length === 0 &&
    gameResults.genres.length === 0

  const noDevResults =
    activeTab === 'devs' &&
    hasQuery &&
    !gamesLoading &&
    !gamesError &&
    gameResults.developers.length === 0

  // Reviews / Users / Lists searches — async, simple debounce on the query.
  const [reviewsRows, setReviewsRows] = useState([])
  const [reviewsLoading, setReviewsLoading] = useState(false)
  const [usersRows, setUsersRows] = useState([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [listsRows, setListsRows] = useState([])
  const [listsLoading, setListsLoading] = useState(false)
  reviewsLoadingRef.current = reviewsLoading
  usersLoadingRef.current = usersLoading
  listsLoadingRef.current = listsLoading

  // Questions tab — the same qa_search RPC and cache key the Q&A search
  // screen uses, so a term searched in either is warm in the other.
  const { tick: qaHideTick } = useQaHides()
  const questionsActive = activeTab === 'questions' && !!committedQuery
  const {
    data: questionsData,
    error: questionsError,
    refresh: refreshQuestions,
  } = useCachedResource(
    questionsActive ? qaSearchKey(null, committedQuery) : null,
    () => qaSearch(committedQuery),
    { enabled: questionsActive }
  )
  const questionsRows = useMemo(
    () =>
      (Array.isArray(questionsData) ? questionsData : []).filter(
        (item) => item?.id && !isQaQuestionHidden(item.id)
      ),
    [questionsData, qaHideTick]
  )
  useWarmTopQuestions(questionsRows.map((item) => item.id))
  // Loading until this exact term has an answer (or an error). Covers the
  // debounce gap too, so a half-typed term never flashes "no matches".
  const questionsLoading =
    activeTab === 'questions' &&
    hasQuery &&
    (committedQuery !== trimmedQuery || (questionsData === undefined && !questionsError))

  const handleTapGenreCard = useCallback(
    (slug) => {
      navigate(`/browse/${slug}`)
    },
    [navigate]
  )

  // Reviews tab — debounced search.
  useEffect(() => {
    if (activeTab !== 'reviews') return
    if (!committedQuery) {
      setReviewsRows([])
      setReviewsLoading(false)
      return
    }
    let cancelled = false
    const quiet = resumeQuietRef.current
    if (!quiet) setReviewsLoading(true)
    searchReviewsByText(committedQuery, 20)
      .then((rows) => {
        if (!cancelled) setReviewsRows(rows)
      })
      .finally(() => {
        if (!cancelled) setReviewsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, committedQuery, resumeKey])

  // Users tab — debounced search. Also runs for the All tab so its
  // Users preview section shares this one query instead of firing a
  // second lookup when the user switches from All to Users.
  useEffect(() => {
    if (activeTab !== 'users' && activeTab !== 'all') return
    if (!committedQuery) {
      setUsersRows([])
      setUsersLoading(false)
      return
    }
    let cancelled = false
    const quiet = resumeQuietRef.current
    if (!quiet) setUsersLoading(true)
    searchUsers(committedQuery, 20)
      .then((rows) => {
        if (!cancelled) setUsersRows(rows)
      })
      .finally(() => {
        if (!cancelled) setUsersLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, committedQuery, resumeKey])

  // Lists tab — debounced search.
  useEffect(() => {
    if (activeTab !== 'lists') return
    if (!committedQuery) {
      setListsRows([])
      setListsLoading(false)
      return
    }
    let cancelled = false
    const quiet = resumeQuietRef.current
    if (!quiet) setListsLoading(true)
    searchPublicLists(committedQuery, 20)
      .then((rows) => {
        if (!cancelled) setListsRows(rows)
      })
      .finally(() => {
        if (!cancelled) setListsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, committedQuery, resumeKey])

  // After the tab fetches above have read it.
  useEffect(() => {
    resumeQuietRef.current = false
  }, [resumeKey])

  /**
   * Record a term the user has actually searched. Writes to the shared
   * 'queries' list behind Recent Searches, plus the Reviews tab's own
   * chip list when that is where the search happened.
   */
  const commitRecentQuery = useCallback(
    (text) => {
      const t = (text || '').trim()
      if (t.length < MIN_RECENT_QUERY_LENGTH) return
      const item = { id: t.toLowerCase(), query: t }
      addRecent('queries', item)
      if (activeTab === 'reviews') addRecent('reviews', item)
    },
    [activeTab]
  )

  // "Submit on pause" — 1.5s after the user stops typing, the term counts
  // as searched. Independent of the 300ms search debounce, and the only
  // path that catches mobile users who never press the return key.
  useEffect(() => {
    if (submitTimerRef.current) {
      clearTimeout(submitTimerRef.current)
      submitTimerRef.current = null
    }
    if (!trimmedQuery) return
    submitTimerRef.current = setTimeout(() => {
      commitRecentQuery(trimmedQuery)
    }, SUBMIT_AFTER_MS)
    return () => {
      if (submitTimerRef.current) {
        clearTimeout(submitTimerRef.current)
        submitTimerRef.current = null
      }
    }
  }, [trimmedQuery, commitRecentQuery])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => setHasScrolled(el.scrollTop > 0)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  // Remember this history entry's text and tab. The scroll offset lives on
  // .main-content — the app's only scroller — not on .search-page.
  useEffect(() => {
    writeSearchSession(location.key, { query, activeTab })
  }, [location.key, query, activeTab])

  useEffect(() => {
    const el = scrollRef.current?.closest('.main-content')
    if (!el) return undefined
    let timer = 0
    const save = () => writeSearchSession(location.key, { scrollTop: el.scrollTop })
    const onScroll = () => {
      clearTimeout(timer)
      timer = setTimeout(save, 150)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      clearTimeout(timer)
    }
  }, [location.key])

  // Layout cleanup still sees the offset. A passive cleanup would run after
  // App resets .main-content to 0 on the way out and would store that 0.
  useLayoutEffect(() => {
    const el = scrollRef.current?.closest('.main-content')
    return () => {
      if (el) writeSearchSession(location.key, { scrollTop: el.scrollTop })
    }
  }, [location.key])

  // Put the saved offset back once the restored results are tall enough
  // to hold it. App's own restore runs before those rows exist.
  useLayoutEffect(() => {
    const top = pendingScrollRef.current
    if (!top) return undefined
    const el = scrollRef.current?.closest('.main-content')
    if (!el) return undefined
    let frame = 0
    let cancelled = false
    const deadline = performance.now() + 1500
    // A touch or wheel means the user has taken the page. The scrollTop
    // already on .main-content is the page we just left, not a gesture.
    const stop = () => {
      cancelled = true
      pendingScrollRef.current = 0
    }
    const tryRestore = () => {
      if (cancelled || !pendingScrollRef.current) return
      const canHold = el.scrollHeight - el.clientHeight >= top - 1
      if (canHold) {
        el.scrollTop = top
        pendingScrollRef.current = 0
        return
      }
      if (performance.now() > deadline) {
        pendingScrollRef.current = 0
        return
      }
      frame = requestAnimationFrame(tryRestore)
    }
    el.addEventListener('wheel', stop, { passive: true, once: true })
    el.addEventListener('touchstart', stop, { passive: true, once: true })
    tryRestore()
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      el.removeEventListener('wheel', stop)
      el.removeEventListener('touchstart', stop)
    }
  }, [
    query,
    activeTab,
    gameResults,
    gamesLoading,
    usersRows,
    usersLoading,
    reviewsRows,
    reviewsLoading,
    listsRows,
    listsLoading,
    questionsRows,
    questionsLoading,
  ])

  useEffect(() => {
    setFocusedIndex(-1)
  }, [query, activeTab])

  /* ── Action callbacks ───────────────────────────────────────── */

  const handleSubmit = useCallback(
    (e) => {
      e.preventDefault()
      if (!query.trim()) return
      commitRecentQuery(query)
      inputRef.current?.blur()
    },
    [query, commitRecentQuery]
  )

  const handleGameTap = useCallback(
    (game) => {
      commitRecentQuery(trimmedQuery)
      navigate(`/game/${game.id}`, { state: getGameNavStub(game) })
    },
    [navigate, commitRecentQuery, trimmedQuery]
  )

  const handleGenreTap = useCallback(
    (genreKey) => {
      navigate(`/browse/${genreKey}`)
    },
    [navigate]
  )

  // Sprint 1 P4: developer rows MUST route to /developer/:name. Do not change.
  const handleDevTap = useCallback(
    (devName) => {
      addRecent('devs', { id: devName.toLowerCase(), name: devName })
      commitRecentQuery(trimmedQuery)
      navigate(`/developer/${encodeURIComponent(devName)}`)
    },
    [navigate, commitRecentQuery, trimmedQuery]
  )

  /**
   * Empty the field and drop every piece of results state. Does not
   * touch persisted recent-searches — that's the separate "Clear all"
   * control. Tab reset is the ✕ path only (fresh-entry empty state).
   */
  const resetResultsState = useCallback(() => {
    setQuery('')
    setReviewsRows([])
    setReviewsLoading(false)
    setUsersRows([])
    setUsersLoading(false)
    setListsRows([])
    setListsLoading(false)
    setFocusedIndex(-1)
  }, [])

  const handleClear = useCallback(() => {
    pendingScrollRef.current = 0
    clearSearchSession(location.key)
    resetResultsState()
    setActiveTab('all')
    const el = scrollRef.current?.closest('.main-content')
    if (el) el.scrollTop = 0
    inputRef.current?.focus()
  }, [resetResultsState, location.key])

  const handleCancel = useCallback(() => {
    resetResultsState()
    inputRef.current?.blur()
  }, [resetResultsState])

  const handleFocus = useCallback(() => {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current)
      blurTimerRef.current = null
    }
    setIsFocused(true)
  }, [])

  const handleBlur = useCallback(() => {
    blurTimerRef.current = setTimeout(() => {
      blurTimerRef.current = null
      setIsFocused(false)
    }, 150)
  }, [])

  // Developers are no longer rendered inline on the Games tab (they have
  // their own tab now), so keyboard nav here only walks games + genres.
  const flatGameResults = useMemo(
    () => [
      ...gameResults.games.map((g) => ({ type: 'game', data: g })),
      ...gameResults.genres.map((g) => ({ type: 'genre', data: g })),
    ],
    [gameResults]
  )

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === 'Escape') {
        resetResultsState()
        inputRef.current?.blur()
        return
      }
      if (activeTab !== 'games') return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setFocusedIndex((prev) =>
          prev < flatGameResults.length - 1 ? prev + 1 : prev
        )
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setFocusedIndex((prev) => (prev > 0 ? prev - 1 : -1))
      }
      if (
        e.key === 'Enter' &&
        focusedIndex >= 0 &&
        focusedIndex < flatGameResults.length
      ) {
        e.preventDefault()
        const item = flatGameResults[focusedIndex]
        if (item.type === 'game') handleGameTap(item.data)
        else if (item.type === 'genre') handleGenreTap(item.data.key)
      }
    },
    [activeTab, flatGameResults, focusedIndex, handleGameTap, handleGenreTap, resetResultsState]
  )

  const showCancelBtn = isFocused || query.length > 0

  /**
   * Tapping a recent search re-runs it. Setting the query drives exactly
   * the same debounced fetch a keystroke would, so results arrive without
   * the user retyping or pressing return. The field is left unfocused so
   * the on-screen keyboard doesn't immediately cover those results.
   */
  const handleRecentQueryTap = useCallback(
    (queryText) => {
      setQuery(queryText)
      // addRecent dedupes, so this just bumps the term back to the top.
      commitRecentQuery(queryText)
    },
    [commitRecentQuery]
  )

  const handleUserTap = useCallback(
    (item) => {
      addRecent('users', {
        id: item.username || item.id,
        userId: item.userId || null,
        username: item.username,
        displayName: item.displayName,
        avatarUrl: item.avatarUrl || null,
      })
      commitRecentQuery(trimmedQuery)
      if (item.username) {
        navigate(`/user/${encodeURIComponent(item.username)}`)
      } else if (item.id) {
        navigate(`/user/id/${encodeURIComponent(item.id)}`)
      }
    },
    [navigate, commitRecentQuery, trimmedQuery]
  )

  const handleListTap = useCallback(
    (list) => {
      addRecent('lists', {
        id: list.id,
        name: list.name,
        description: list.description || '',
        author: list.author || null,
        // The games the cover draws (designed or automatic), so a recent
        // row renders the same cover without the full list.
        previewGames: resolveCover(list).games,
        coverImageUrl: list.coverImageUrl || null,
        cover: list.cover || null,
        coverText: list.coverText || '',
        coverSubtext: list.coverSubtext || '',
      })
      commitRecentQuery(trimmedQuery)
      navigate(`/list/${list.id}`)
    },
    [navigate, commitRecentQuery, trimmedQuery]
  )

  /* ── Render ─────────────────────────────────────────────────── */

  return (
    <div className="search-page" ref={scrollRef}>
      {/* Sticky header — search input + cancel button (UNCHANGED structure). */}
      <div className={`sp-header${hasScrolled ? ' sp-header--bordered' : ''}`}>
        <form onSubmit={handleSubmit} className="sp-form" role="search">
          <SearchField
            ref={inputRef}
            busy={
              Boolean(query.trim()) &&
              (gamesLoading || reviewsLoading || usersLoading || listsLoading || questionsLoading)
            }
            aria-label="Search"
            placeholder={
              activeTab === 'all'
                ? 'Search games, developers, users...'
                : activeTab === 'games'
                ? 'Search games or genres...'
                : activeTab === 'devs'
                ? 'Search developers...'
                : activeTab === 'reviews'
                ? 'Search reviews...'
                : activeTab === 'users'
                ? 'Search users...'
                : activeTab === 'questions'
                ? 'Search questions...'
                : 'Search lists...'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={handleClear}
            onFocus={handleFocus}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
          />
          {showCancelBtn && (
            <button
              type="button"
              className="sp-cancel-btn"
              onClick={handleCancel}
            >
              Cancel
            </button>
          )}
        </form>

        <PillTabs
          items={SEARCH_TABS}
          value={activeTab}
          ariaLabel="Search categories"
          onChange={(id) => {
            if (activeTab !== id) hapticImpact('Light')
            setActiveTab(id)
          }}
        />
      </div>

      <ContentSwap swapKey={activeTab} className="sp-tab-content">
        {/* ALL TAB — default landing tab; empty state reuses the Games
            tab's existing landing content (out of scope to redesign). */}
        {activeTab === 'all' && (
          <>
            {!hasQuery && (
              <SearchLandingEmpty
                queryRecents={queryRecents}
                onClearQueries={() => clearRecents('queries')}
                onTapQuery={handleRecentQueryTap}
                onRemoveQuery={(id) => removeRecent('queries', id)}
                onTapGame={(item) =>
                  navigate(`/game/${item.id}`, { state: getGameNavStub(item) })
                }
                continuePlaying={continuePlaying}
                onTapGenreCard={(slug) => navigate(`/browse/${slug}`)}
              />
            )}
            {hasQuery && (
              <AllTabResults
                query={query}
                gameResults={gameResults}
                gamesLoading={gamesLoading}
                gamesError={gamesError}
                usersRows={usersRows}
                usersLoading={usersLoading}
                onTapGame={handleGameTap}
                onTapDev={handleDevTap}
                onTapUser={handleUserTap}
                onRetry={() => setQuery((q) => q + ' ')}
                currentUserId={currentUserId}
                onTapGenreCard={handleTapGenreCard}
              />
            )}
          </>
        )}

        {/* GAMES TAB */}
        {activeTab === 'games' && (
          <>
            {!hasQuery && (
              <SearchLandingEmpty
                queryRecents={queryRecents}
                onClearQueries={() => clearRecents('queries')}
                onTapQuery={handleRecentQueryTap}
                onRemoveQuery={(id) => removeRecent('queries', id)}
                onTapGame={(item) =>
                  navigate(`/game/${item.id}`, { state: getGameNavStub(item) })
                }
                continuePlaying={continuePlaying}
                onTapGenreCard={(slug) => navigate(`/browse/${slug}`)}
              />
            )}
            {hasQuery && (
              <GamesTabResults
                query={query}
                results={gameResults}
                isLoading={gamesLoading}
                error={gamesError}
                focusedIndex={focusedIndex}
                onTapGame={handleGameTap}
                onTapGenre={handleGenreTap}
                onRetry={() => setQuery((q) => q + ' ')}
                noResults={noGameResults}
                onTapGenreCard={handleTapGenreCard}
                gamesResultsRef={gamesResultsRef}
                parsedFilters={parsedFilters}
              />
            )}
          </>
        )}

        {/* DEVS TAB */}
        {activeTab === 'devs' && (
          <>
            {!hasQuery && (
              <DevsTabEmpty
                recents={devsRecents}
                onClearAll={() => clearRecents('devs')}
                onTapDev={handleDevTap}
                onRemoveDev={(id) => removeRecent('devs', id)}
              />
            )}
            {hasQuery && (
              <DevsTabResults
                query={query}
                developers={gameResults.developers}
                isLoading={gamesLoading}
                error={gamesError}
                onTapDev={handleDevTap}
                onRetry={() => setQuery((q) => q + ' ')}
                noResults={noDevResults}
                onTapGenreCard={handleTapGenreCard}
              />
            )}
          </>
        )}

        {/* REVIEWS TAB */}
        {activeTab === 'reviews' && (
          <>
            {!hasQuery && (
              <ReviewsTabEmpty
                recents={reviewsRecents}
                onClearAll={() => clearRecents('reviews')}
                onTapChip={handleRecentQueryTap}
                onRemoveChip={(id) => removeRecent('reviews', id)}
              />
            )}
            {hasQuery && (
              <ReviewsTabResults rows={reviewsRows} isLoading={reviewsLoading} />
            )}
          </>
        )}

        {/* USERS TAB */}
        {activeTab === 'users' && (
          <>
            {!hasQuery && (
              <UsersTabEmpty
                recents={usersRecents}
                onClearAll={() => clearRecents('users')}
                onTapUser={handleUserTap}
                onRemoveUser={(id) => removeRecent('users', id)}
              />
            )}
            {hasQuery && (
              <UsersTabResults
                query={query}
                rows={usersRows}
                isLoading={usersLoading}
                onTapUser={handleUserTap}
                currentUserId={currentUserId}
                onTapGenreCard={handleTapGenreCard}
              />
            )}
          </>
        )}

        {/* LISTS TAB */}
        {activeTab === 'lists' && (
          <>
            {!hasQuery && (
              <ListsTabEmpty
                recents={listsRecents}
                onClearAll={() => clearRecents('lists')}
                onTapList={handleListTap}
                onRemoveList={(id) => removeRecent('lists', id)}
              />
            )}
            {hasQuery && (
              <ListsTabResults
                rows={listsRows}
                isLoading={listsLoading}
                onTapList={handleListTap}
              />
            )}
          </>
        )}

        {/* QUESTIONS TAB */}
        {activeTab === 'questions' && (
          <>
            {!hasQuery && <QuestionsTabEmpty />}
            {hasQuery && (
              <QuestionsTabResults
                rows={questionsRows}
                query={committedQuery}
                isLoading={questionsLoading}
                error={questionsError}
                onRetry={() => refreshQuestions().catch(() => {})}
              />
            )}
          </>
        )}
      </ContentSwap>
    </div>
  )
}

export default Search
