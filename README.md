# Public Repository Search

A zero-dependency web application (vanilla HTML5, CSS3, and ES6+ JavaScript) that searches public GitHub repositories via the live [GitHub REST Search Repositories API](https://docs.github.com/en/rest/search/search#search-repositories).

The app is engineered around an **explicit, mutually exclusive UI state machine** (`idle`, `loading`, `success`, `empty`, `error`), resilient async request lifecycle management (`AbortController` + request ID guards), and accessible visual/semantic distinctions between **loading**, **empty (successful zero-match result)**, and **error (request failure)**.

---

## Quick Start

No build step or dependencies are required.

### Option 1: Serve locally (recommended)
```bash
python3 -m http.server 8000
```
Then open `http://localhost:8000` in your browser.

### Option 2: Open directly
Open `index.html` directly in any modern browser.

---

## Project Structure

| File | Responsibility |
| --- | --- |
| `index.html` | Semantic HTML5 landmarks (`<header>`, `<main>`, `<section>`, `<form>`, `<footer>`), labeled inputs, collapsible Reviewer Demo Controls toolbar, accessible live regions, and five dedicated mutually exclusive state view containers. |
| `styles.css` | Zero-dependency responsive CSS3 (tested down to `320px` with zero horizontal scroll), high-contrast `:focus-visible` rings, shimmer skeleton loaders, calm neutral slate/blue styling for `empty`, and distinct crimson alert styling for `error`. |
| `app.js` | Explicit finite state machine (`UI_STATE`), `AbortController` cancellation + monotonic `requestId` staleness guard, safe DOM rendering (no `innerHTML` interpolation), structured HTTP/network error classification (*what failed + what to do*), and demo trigger handlers. |
| `README.md` | Architecture notes and step-by-step reviewer verification instructions. |

---

## State Architecture (`idle` | `loading` | `success` | `empty` | `error`)

Rather than combining loose boolean flags (`isLoading`, `hasError`, `isEmpty`) that can accidentally overlap, the UI is driven by a single immutable `appState` object with a `status` discriminator. Every render runs through `transition(nextState) -> render(appState)`:

1. Sets `data-ui-state="<status>"` and `aria-busy="true|false"` on `#state-region`.
2. Updates the live state indicator badge in the header.
3. Sets `viewEl.hidden = (statusKey !== state.status)` across all five views so **strictly one view can ever be active at a time**.

```text
                       ┌──────────────────────┐
                       │         idle         │
                       └──────────┬───────────┘
                                  │ submit query / preset chip / demo trigger
                                  ▼
                       ┌──────────────────────┐
              ┌────────┤       loading        ├────────┐
              │        └──┬────────────────┬──┘        │
              │           │                │           │
     200 OK   │   200 OK  │                │ HTTP 4xx/ │ Cancel / Clear
   items > 0  │ items = 0 │                │ 5xx / Net │ (AbortController)
              ▼           ▼                ▼           ▼
       ┌───────────┐ ┌─────────┐     ┌───────────┐ ┌────────┐
       │  success  │ │  empty  │     │   error   │ │  idle  │
       └───────────┘ └─────────┘     └─────┬─────┘ └────────┘
                                           │ Retry Search
                                           └──────────────► loading
```

### Why `loading`, `empty`, and `error` Are Strictly Distinct

| State | Meaning | Visual & Copy Treatment | ARIA Semantics |
| --- | --- | --- | --- |
| **`loading`** | A live API request is in flight. | Calm indigo/blue banner, animated spinner, status text quoting the active query, 4 skeleton cards, and a **Cancel** button. Duplicate identical submissions are guarded while editing the input re-enables Submit and aborts the stale request via `AbortController`. | `aria-busy="true"` on `#state-region`; `role="status"` + `aria-live="polite"` on `#view-loading`. |
| **`empty`** | The search **succeeded** (`HTTP 200 OK`) and matched `0` repositories. Presented as a valid result, **never** as an error. | Neutral cool slate/blue card, inbox icon, *"Search Succeeded · 0 Matches (HTTP 200 OK)"* badge, explicit copy confirming the search succeeded with 0 matches, keyword suggestions, and quick-recovery chips. Zero red/warning styling. | `role="status"` + `aria-live="polite"` on `#view-empty`. |
| **`error`** | The request **failed** (network offline, HTTP `403`/`429` rate limit, HTTP `422` validation error, HTTP `404` invalid endpoint, HTTP `5xx`, or timeout). | Distinct crimson alert card with left accent bar, alert icon, HTTP/network diagnostic badge, separate **"What failed"** and **"What to do next"** boxes, and a working **Retry Search** button. | `role="alert"` + `aria-live="assertive"` on `#view-error`. |

---

## How to Verify All Three States Without Editing Code

Every state can be verified in **two independent ways**: via the one-click **Reviewer Demo Controls** toolbar and via **natural inputs / network conditions**.

### Method A: One-Click Reviewer Demo Controls (Fastest)

Open the app and locate the **Reviewer Demo Controls** panel directly beneath the search bar (expanded by default, collapsible via click/keyboard):

1. **Verify the Loading State**
   - Click **Demo: Loading State**.
   - **What happens:** Executes a real `GET https://api.github.com/search/repositories?q=react&per_page=15` request paired with an intentional ~2.5-second abortable visual hold.
   - **What to inspect:**
     - Header state badge switches to `loading` (`data-ui-state="loading"`, `aria-busy="true"`).
     - Spinner, status banner (*`Searching GitHub public repositories for "react"…`*), and 4 animated skeleton cards appear.
     - Submit button shows `Searching…` and is disabled for the same query to guard duplicate submission.
     - Clicking **Cancel** (or editing the query and pressing Enter) immediately aborts the in-flight request via `AbortController`.
     - After ~2.5 seconds, live GitHub results render in the `success` state.

2. **Verify the Empty State (0 Results — Neutral Result, Not an Error)**
   - Click **Demo: Empty State (0 Results)**.
   - **What happens:** Populates the search input with `zzznomatchrepo987654321` and calls the **live** GitHub API (`200 OK`, `total_count: 0`, `items: []`).
   - **What to inspect:**
     - Header state badge switches to `empty` (`data-ui-state="empty"`).
     - Card uses neutral slate/blue styling and an inbox icon (no red borders or warning icons).
     - Pill explicitly reads **Search Succeeded · 0 Matches (HTTP 200 OK)** and body copy states that the search succeeded and matched 0 public repositories, followed by suggestions to broaden keywords.

3. **Verify the Error State (What Failed + What To Do + Retry)**
   - Click **Demo: Error State**.
   - **What happens:** Sends a real `fetch` request to the non-existent endpoint `https://api.github.com/search/repositories-invalid-endpoint`, exercising the live error-handling pipeline (HTTP `404` or network failure).
   - **What to inspect:**
     - Header state badge switches to `error` (`data-ui-state="error"`).
     - Distinct crimson alert card renders inside `role="alert"`.
     - Clearly separates **What failed** (the exact failed endpoint / HTTP status) and **What to do next** (actionable recovery instructions).
     - Click **Retry Search**: transitions `error -> loading -> success` by retrying the query against the valid live GitHub Search API.

---

### Method B: Natural Inputs & Browser DevTools (Zero Demo Buttons Needed)

1. **Natural Success State**
   - Click the `react` or `linux kernel` example chip (or type any keyword and press Enter).
   - Confirm the result count header (e.g., *"Showing 15 of … public repositories matching 'react'"*) and repository cards displaying `owner/repo` external link, description (or *"No description provided"*), primary language, stars, forks, and last updated date.

2. **Natural Loading State**
   - Open Browser DevTools → **Network** tab → set throttling to **Slow 3G**.
   - Submit any search query (e.g., `three.js`) to observe the live loading banner, spinner, and skeleton cards before results arrive.
   - While loading, type a different query and submit again to verify the previous request shows as `(canceled)` in the Network tab via `AbortController`.

3. **Natural Empty State (`200 OK` with `total_count: 0`)**
   - Type `xyzzy999nonexistentrepo12345` into the search input and click **Search**.
   - Inspect the Network tab: GitHub returns `200 OK` with `{ "total_count": 0, "items": [] }`, and the UI renders the neutral `empty` result card.

4. **Natural Error States**
   - **HTTP 422 Validation Error:** Type a lone qualifier such as `user:` into the search box and click **Search**. GitHub responds with `422 Unprocessable Entity`, and the Error view explains that the query syntax was rejected and instructs how to fix incomplete qualifiers.
   - **Offline / Network Error:** In DevTools → **Network** tab, toggle **Offline**, then submit a search. The Error view detects the offline/network failure, explains what failed, tells you to reconnect, and lets you recover via **Retry Search** once back online.
   - **HTTP 403 / 429 Rate Limit:** Unauthenticated GitHub Search API requests allow 10 searches per minute. Exceeding that limit returns HTTP `403`/`429`; the Error view calculates the wait time from `X-RateLimit-Reset` and displays when to retry.

---

## Accessibility & Responsive Checklist

- **Semantic HTML5 landmarks:** `<header>`, `<main>`, `<section>`, `<form role="search">`, `<footer>`, and a keyboard skip link.
- **Explicit form labeling:** `<label for="search-input">`, `aria-describedby` hints, and `aria-invalid` validation feedback when submitting blank input.
- **Keyboard navigation:** All buttons, chips, links, and collapsible demo controls are reachable via `Tab` / `Shift+Tab` with high-contrast `3px` `:focus-visible` rings.
- **Screen reader live announcements:** `role="status"` (`aria-live="polite"`) for loading, empty results, and result count summaries; `role="alert"` (`aria-live="assertive"`) for errors.
- **Reduced motion:** Respects `@media (prefers-reduced-motion: reduce)` by disabling skeleton shimmer and slowing spinner rotation.
- **Responsive layout:** Adapts down to `320px` viewport width with zero horizontal scrolling (`overflow-x: clip`, fluid flexbox/grid wrapping, `overflow-wrap: anywhere` on long repository names and URLs).
