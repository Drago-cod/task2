/**
 * Public Repository Search — Application Logic
 *
 * Architecture highlights:
 * - Explicit, mutually exclusive finite state machine:
 *     idle | loading | success | empty | error
 * - Race-condition protection via AbortController + monotonic request IDs.
 * - Live GitHub REST Search Repositories API integration with zero dependencies.
 * - Distinct handling of successful 0-result searches (empty) vs. request failures (error).
 * - Structured, actionable error classification (what failed + what to do next).
 */

(() => {
  'use strict';

  /* ========================================================================
     1. Constants & Configuration
     ======================================================================== */
  const GITHUB_SEARCH_ENDPOINT = 'https://api.github.com/search/repositories';
  const DEMO_INVALID_ENDPOINT = 'https://api.github.com/search/repositories-invalid-endpoint';
  const DEMO_EMPTY_QUERY = 'zzznomatchrepo987654321';
  const DEMO_DEFAULT_QUERY = 'react';
  const DEMO_LOADING_HOLD_MS = 2500;
  const RESULTS_PER_PAGE = 15;
  const REQUEST_TIMEOUT_MS = 15000;

  /**
   * Mutually exclusive UI states.
   * Only one state can be active at any time.
   */
  const UI_STATE = Object.freeze({
    IDLE: 'idle',
    LOADING: 'loading',
    SUCCESS: 'success',
    EMPTY: 'empty',
    ERROR: 'error',
  });

  /** Standard GitHub language badge colors for visual scannability. */
  const LANGUAGE_COLORS = Object.freeze({
    JavaScript: '#f1e05a',
    TypeScript: '#3178c6',
    Python: '#3572A5',
    Rust: '#dea584',
    Go: '#00ADD8',
    Java: '#b07219',
    C: '#555555',
    'C++': '#f34b7d',
    'C#': '#178600',
    Ruby: '#701516',
    PHP: '#4F5D95',
    Swift: '#F05138',
    Kotlin: '#A97BFF',
    Shell: '#89e051',
    HTML: '#e34c26',
    CSS: '#563d7c',
    Dart: '#00B4AB',
    Vue: '#41b883',
    Svelte: '#ff3e00',
    Zig: '#ec915c',
    Elixir: '#6e4a7e',
    Scala: '#c22d40',
  });

  const numberFormatter = new Intl.NumberFormat('en-US');
  const dateFormatter = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

  /* ========================================================================
     2. DOM References
     ======================================================================== */
  const dom = {
    searchForm: document.getElementById('search-form'),
    searchInput: document.getElementById('search-input'),
    inputWrapper: document.querySelector('.input-wrapper'),
    clearButton: document.getElementById('clear-button'),
    submitButton: document.getElementById('submit-button'),
    validationMsg: document.getElementById('search-validation-msg'),

    stateBadge: document.getElementById('state-badge'),
    stateRegion: document.getElementById('state-region'),
    politeAnnouncer: document.getElementById('polite-announcer'),

    // Mutually exclusive state views
    views: {
      [UI_STATE.IDLE]: document.getElementById('view-idle'),
      [UI_STATE.LOADING]: document.getElementById('view-loading'),
      [UI_STATE.SUCCESS]: document.getElementById('view-success'),
      [UI_STATE.EMPTY]: document.getElementById('view-empty'),
      [UI_STATE.ERROR]: document.getElementById('view-error'),
    },

    // Loading view elements
    loadingStatusText: document.getElementById('loading-status-text'),
    loadingSubtext: document.getElementById('loading-subtext'),
    cancelSearchBtn: document.getElementById('cancel-search-btn'),

    // Success view elements
    resultsCount: document.getElementById('results-count'),
    resultsList: document.getElementById('results-list'),

    // Empty view elements
    emptyMessage: document.getElementById('empty-message'),
    emptyResetBtn: document.getElementById('empty-reset-btn'),

    // Error view elements
    errorBadge: document.getElementById('error-badge'),
    errorTitle: document.getElementById('error-title'),
    errorWhatFailed: document.getElementById('error-what-failed'),
    errorWhatToDo: document.getElementById('error-what-to-do'),
    errorMeta: document.getElementById('error-meta'),
    retryButton: document.getElementById('retry-button'),
    errorResetBtn: document.getElementById('error-reset-btn'),

    // Reviewer Demo Controls
    demoLoadingBtn: document.getElementById('demo-loading-btn'),
    demoEmptyBtn: document.getElementById('demo-empty-btn'),
    demoErrorBtn: document.getElementById('demo-error-btn'),
  };

  /* ========================================================================
     3. State Machine & Request Tracking
     ======================================================================== */
  let appState = Object.freeze({
    status: UI_STATE.IDLE,
    query: '',
  });

  /** Active AbortController for cancelling stale or user-cancelled requests. */
  let activeController = null;

  /** Monotonic counter guaranteeing late-resolving promises never overwrite newer state. */
  let activeRequestId = 0;

  /**
   * Single source of truth for transitioning the UI state machine.
   * Ensures every transition moves into exactly one valid, immutable state.
   */
  function transition(nextState) {
    if (!Object.values(UI_STATE).includes(nextState.status)) {
      throw new Error(`Invalid UI state transition: "${nextState.status}"`);
    }

    appState = Object.freeze(nextState);
    render(appState);
  }

  /** Aborts any currently in-flight network request or demo hold. */
  function abortActiveRequest() {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  /* ========================================================================
     4. Rendering (Driven Strictly by appState.status)
     ======================================================================== */
  function render(state) {
    // 1. Update top-level ARIA & state attributes
    dom.stateRegion.dataset.uiState = state.status;
    dom.stateRegion.setAttribute('aria-busy', String(state.status === UI_STATE.LOADING));

    // 2. Update visual state machine indicator badge
    dom.stateBadge.textContent = state.status;
    dom.stateBadge.className = `state-badge state-badge--${state.status}`;

    // 3. Enforce mutual exclusivity: show ONLY the view for state.status
    for (const [statusKey, viewEl] of Object.entries(dom.views)) {
      viewEl.hidden = statusKey !== state.status;
    }

    // Clear stale list nodes whenever leaving the success state
    if (state.status !== UI_STATE.SUCCESS && dom.resultsList.childElementCount > 0) {
      dom.resultsList.replaceChildren();
    }

    // 4. Populate active state view content
    switch (state.status) {
      case UI_STATE.IDLE:
        break;

      case UI_STATE.LOADING:
        renderLoadingView(state);
        break;

      case UI_STATE.SUCCESS:
        renderSuccessView(state);
        break;

      case UI_STATE.EMPTY:
        renderEmptyView(state);
        break;

      case UI_STATE.ERROR:
        renderErrorView(state);
        break;
    }

    // 5. Synchronize form controls (duplicate-submission guard & clear button)
    syncFormControls();
  }

  function renderLoadingView(state) {
    dom.loadingStatusText.textContent =
      `Searching GitHub public repositories for "${state.query}"…`;

    if (state.isDemoHold) {
      dom.loadingSubtext.textContent =
        'Reviewer demo hold (~2.5 seconds) is active alongside a live GitHub API request so you can inspect the spinner, skeleton cards, and status region.';
    } else if (state.isDemoError) {
      dom.loadingSubtext.textContent =
        'Sending request to the invalid demo endpoint to demonstrate error handling…';
    } else {
      dom.loadingSubtext.textContent =
        'Querying live data from api.github.com/search/repositories.';
    }
  }

  function renderSuccessView(state) {
    const shownCount = state.items.length;
    const totalFormatted = numberFormatter.format(state.totalCount);
    const repoNoun = state.totalCount === 1 ? 'public repository' : 'public repositories';

    const summaryText =
      `Showing ${shownCount} of ${totalFormatted} ${repoNoun} matching '${state.query}'`;

    dom.resultsCount.textContent = summaryText;
    announcePolite(summaryText);

    // Build all repository cards safely with DOM APIs (no innerHTML interpolation)
    const fragment = document.createDocumentFragment();
    for (const repo of state.items) {
      fragment.appendChild(createRepoCard(repo));
    }
    dom.resultsList.replaceChildren(fragment);
  }

  function renderEmptyView(state) {
    // Explicitly communicate that the search SUCCEEDED and returned 0 repositories
    dom.emptyMessage.textContent =
      `Your search for "${state.query}" succeeded and matched 0 public repositories on GitHub. No error occurred — there are simply no public repositories matching that query.`;
  }

  function renderErrorView(state) {
    const { badge, title, whatFailed, whatToDo, meta } = state.error;

    dom.errorBadge.textContent = badge;
    dom.errorTitle.textContent = title;
    dom.errorWhatFailed.textContent = whatFailed;
    dom.errorWhatToDo.textContent = whatToDo;

    if (meta) {
      dom.errorMeta.textContent = meta;
      dom.errorMeta.hidden = false;
    } else {
      dom.errorMeta.textContent = '';
      dom.errorMeta.hidden = true;
    }
  }

  /**
   * Builds a semantic, accessible repository list item card using safe DOM nodes.
   */
  function createRepoCard(repo) {
    const li = document.createElement('li');
    li.className = 'repo-card';

    // Header & Link
    const header = document.createElement('div');
    header.className = 'repo-card-header';

    const title = document.createElement('h3');
    title.className = 'repo-title';

    const link = document.createElement('a');
    link.className = 'repo-link';
    link.href = repo.html_url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = repo.full_name;

    // External link indicator icon
    link.appendChild(createExternalLinkIcon());

    title.appendChild(link);
    header.appendChild(title);
    li.appendChild(header);

    // Description (with clean fallback when null or blank)
    const desc = document.createElement('p');
    const cleanDesc = typeof repo.description === 'string' ? repo.description.trim() : '';
    if (cleanDesc) {
      desc.className = 'repo-description';
      desc.textContent = cleanDesc;
    } else {
      desc.className = 'repo-description repo-description--empty';
      desc.textContent = 'No description provided';
    }
    li.appendChild(desc);

    // Metadata Row: Primary language, Stars, Forks, Last Updated
    const meta = document.createElement('div');
    meta.className = 'repo-meta';

    // 1. Primary Programming Language
    const langItem = document.createElement('span');
    langItem.className = 'repo-meta-item';
    const langDot = document.createElement('span');
    langDot.className = 'lang-dot';
    langDot.setAttribute('aria-hidden', 'true');
    if (repo.language && LANGUAGE_COLORS[repo.language]) {
      langDot.style.backgroundColor = LANGUAGE_COLORS[repo.language];
    }
    const langText = document.createElement('span');
    langText.textContent = repo.language || 'No primary language';
    langItem.append(langDot, langText);
    meta.appendChild(langItem);

    // 2. Stars
    const starCount = typeof repo.stargazers_count === 'number' ? repo.stargazers_count : 0;
    const starFormatted = numberFormatter.format(starCount);
    const starsItem = document.createElement('span');
    starsItem.className = 'repo-meta-item';
    starsItem.setAttribute('aria-label', `${starFormatted} stars`);
    starsItem.append(createStarIcon(), document.createTextNode(`${starFormatted} stars`));
    meta.appendChild(starsItem);

    // 3. Forks
    const forkCount = typeof repo.forks_count === 'number' ? repo.forks_count : 0;
    const forkFormatted = numberFormatter.format(forkCount);
    const forksItem = document.createElement('span');
    forksItem.className = 'repo-meta-item';
    forksItem.setAttribute('aria-label', `${forkFormatted} forks`);
    forksItem.append(createForkIcon(), document.createTextNode(`${forkFormatted} forks`));
    meta.appendChild(forksItem);

    // 4. Last Updated Date
    if (repo.updated_at) {
      const updatedDate = new Date(repo.updated_at);
      if (!Number.isNaN(updatedDate.getTime())) {
        const updatedItem = document.createElement('span');
        updatedItem.className = 'repo-meta-item';
        const timeEl = document.createElement('time');
        timeEl.dateTime = repo.updated_at;
        timeEl.title = `Last updated ${updatedDate.toUTCString()}`;
        timeEl.textContent = `Updated ${dateFormatter.format(updatedDate)}`;
        updatedItem.append(createClockIcon(), timeEl);
        meta.appendChild(updatedItem);
      }
    }

    li.appendChild(meta);
    return li;
  }

  /**
   * Synchronizes form button states:
   * - Guards duplicate identical submissions while a search is in flight.
   * - Allows immediate submission if the user edits the query to something new
   *   (which aborts the stale request via AbortController).
   */
  function syncFormControls() {
    const currentInput = dom.searchInput.value;
    const trimmedInput = currentInput.trim();
    const isSameQueryInFlight =
      appState.status === UI_STATE.LOADING && trimmedInput === appState.query;

    dom.submitButton.disabled = isSameQueryInFlight;
    dom.submitButton.textContent = isSameQueryInFlight ? 'Searching…' : 'Search';

    const canClear = currentInput.length > 0 || appState.status !== UI_STATE.IDLE;
    dom.clearButton.disabled = !canClear;
  }

  function showValidationError(message) {
    dom.validationMsg.textContent = message;
    dom.validationMsg.hidden = false;
    dom.inputWrapper.classList.add('input-wrapper--invalid');
    dom.searchInput.setAttribute('aria-invalid', 'true');
  }

  function clearValidationError() {
    if (!dom.validationMsg.hidden) {
      dom.validationMsg.textContent = '';
      dom.validationMsg.hidden = true;
    }
    dom.inputWrapper.classList.remove('input-wrapper--invalid');
    dom.searchInput.removeAttribute('aria-invalid');
  }

  function announcePolite(message) {
    // Clearing first ensures screen readers re-announce identical messages
    dom.politeAnnouncer.textContent = '';
    window.requestAnimationFrame(() => {
      dom.politeAnnouncer.textContent = message;
    });
  }

  /* ========================================================================
     5. GitHub API Client & Error Classification
     ======================================================================== */

  /** Custom error wrapper preserving HTTP response diagnostics. */
  class GitHubApiError extends Error {
    constructor(message, details = {}) {
      super(message);
      this.name = 'GitHubApiError';
      this.status = details.status || null;
      this.apiMessage = details.apiMessage || '';
      this.validationDetail = details.validationDetail || '';
      this.rateLimitRemaining = details.rateLimitRemaining;
      this.rateLimitReset = details.rateLimitReset;
      this.endpoint = details.endpoint || GITHUB_SEARCH_ENDPOINT;
    }
  }

  /**
   * Executes a live GET request to the GitHub Search Repositories API.
   */
  async function fetchRepositories(url, endpoint, signal) {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal,
    });

    // Attempt to parse JSON body for both success and error diagnostics
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const validationDetail =
        Array.isArray(payload?.errors) && payload.errors[0]?.message
          ? payload.errors[0].message
          : '';

      throw new GitHubApiError(`HTTP ${response.status} ${response.statusText}`, {
        status: response.status,
        apiMessage: typeof payload?.message === 'string' ? payload.message : '',
        validationDetail,
        rateLimitRemaining: response.headers.get('x-ratelimit-remaining'),
        rateLimitReset: response.headers.get('x-ratelimit-reset'),
        endpoint,
      });
    }

    if (!payload || !Array.isArray(payload.items) || typeof payload.total_count !== 'number') {
      throw new GitHubApiError('Unexpected JSON schema received from GitHub API', {
        status: response.status,
        endpoint,
      });
    }

    return payload;
  }

  /**
   * Abort-aware delay used solely by the "Demo: Loading State" reviewer trigger
   * so the loading spinner and skeleton cards remain visible long enough to inspect.
   */
  function abortableDelay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(createAbortError(signal.reason));
        return;
      }

      const timerId = window.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);

      function onAbort() {
        window.clearTimeout(timerId);
        reject(createAbortError(signal.reason));
      }

      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function createAbortError(reason) {
    const err = new Error('The request was aborted.');
    err.name = 'AbortError';
    err.reason = reason;
    return err;
  }

  function isAbortError(error, signal) {
    return (
      (error && error.name === 'AbortError') ||
      (signal && signal.aborted)
    );
  }

  /**
   * Translates HTTP, timeout, and network failures into a clear two-part message:
   *   1. whatFailed — specifically describes what went wrong
   *   2. whatToDo   — gives concrete next steps to recover
   */
  function classifyError(error, { query, isDemoError, endpoint }) {
    // 1. Timeout
    if (error && error.name === 'AbortError' && error.reason === 'timeout') {
      const seconds = Math.round(REQUEST_TIMEOUT_MS / 1000);
      return {
        badge: 'Request Timeout',
        title: 'GitHub search request timed out',
        whatFailed: `Request failed: The GitHub API did not respond within ${seconds} seconds while searching for "${query}".`,
        whatToDo: 'Verify that your network connection is stable and api.github.com is reachable, then select "Retry Search" below.',
        meta: `Endpoint: ${endpoint}`,
        httpStatus: null,
      };
    }

    // 2. Structured HTTP errors from GitHub API
    if (error instanceof GitHubApiError) {
      const status = error.status;
      const isRateLimit =
        status === 429 ||
        (status === 403 &&
          (error.rateLimitRemaining === '0' ||
            /rate limit/i.test(error.apiMessage)));

      if (isRateLimit) {
        const waitEstimate = formatRateLimitWait(error.rateLimitReset);
        return {
          badge: `HTTP ${status} · Rate Limited`,
          title: 'GitHub API rate limit exceeded',
          whatFailed: `Request failed: GitHub API rate limit exceeded (HTTP ${status}). Unauthenticated requests to the Search API are capped at 10 requests per minute.`,
          whatToDo: `Wait ${waitEstimate} for the rate limit window to reset, then select "Retry Search" below.`,
          meta: error.apiMessage ? `GitHub message: ${error.apiMessage}` : `Endpoint: ${endpoint}`,
          httpStatus: status,
        };
      }

      if (status === 403) {
        return {
          badge: 'HTTP 403 · Forbidden',
          title: 'Access to GitHub Search API was declined',
          whatFailed: `Request failed: GitHub returned HTTP 403 Forbidden${error.apiMessage ? ` (${error.apiMessage})` : ''}.`,
          whatToDo: 'Wait about 60 seconds in case temporary anti-abuse limits are active, check any VPN/proxy restrictions, then select "Retry Search" below.',
          meta: `Endpoint: ${endpoint}`,
          httpStatus: status,
        };
      }

      if (status === 422) {
        const detail = error.validationDetail || error.apiMessage;
        return {
          badge: 'HTTP 422 · Validation Error',
          title: 'Invalid search query syntax',
          whatFailed: `Request failed: GitHub rejected the query "${query}" with a validation error (HTTP 422)${detail ? ` — ${detail}` : ''}.`,
          whatToDo: 'Edit the search input to fix incomplete or invalid qualifiers (for example, remove a lone "user:" or "language:" without a value), then submit your search again.',
          meta: `Query: "${query}" · Endpoint: ${endpoint}`,
          httpStatus: status,
        };
      }

      if (status === 404) {
        return {
          badge: 'HTTP 404 · Endpoint Not Found',
          title: 'GitHub search endpoint could not be found',
          whatFailed: `Request failed: The API endpoint "${endpoint}" returned HTTP 404 Not Found.`,
          whatToDo: isDemoError
            ? `This error was triggered intentionally by the Reviewer Demo Control against an invalid endpoint. Select "Retry Search" below to run "${query}" against the live GitHub Search API.`
            : 'Verify the API endpoint URL is correct, then select "Retry Search" below.',
          meta: `Requested URL: ${endpoint}?q=${encodeURIComponent(query)}&per_page=${RESULTS_PER_PAGE}`,
          httpStatus: status,
        };
      }

      if (status && status >= 500) {
        return {
          badge: `HTTP ${status} · Server Error`,
          title: 'GitHub search service returned a server error',
          whatFailed: `Request failed: GitHub's servers encountered an internal error (HTTP ${status}) while searching for "${query}".`,
          whatToDo: 'This is a temporary issue on GitHub\'s side. Wait a few moments, then select "Retry Search" below.',
          meta: error.apiMessage ? `GitHub message: ${error.apiMessage}` : `Endpoint: ${endpoint}`,
          httpStatus: status,
        };
      }

      return {
        badge: status ? `HTTP ${status} · Request Failed` : 'API Error',
        title: 'Unexpected error from the GitHub API',
        whatFailed: `Request failed: ${error.message}${error.apiMessage ? ` (${error.apiMessage})` : ''}.`,
        whatToDo: 'Wait a moment and select "Retry Search" below, or try a simpler search query.',
        meta: `Endpoint: ${endpoint}`,
        httpStatus: status,
      };
    }

    // 3. Offline / Network / CORS failure (TypeError thrown by fetch)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        badge: 'Offline · Network Error',
        title: 'No internet connection detected',
        whatFailed: 'Request failed: Your device is currently offline, so the GitHub API could not be reached.',
        whatToDo: 'Reconnect to the internet (or turn off DevTools Offline throttling), then select "Retry Search" below.',
        meta: `Endpoint: ${endpoint}`,
        httpStatus: null,
      };
    }

    if (isDemoError) {
      return {
        badge: 'Network Error · Demo Trigger',
        title: 'Unable to reach invalid demo endpoint',
        whatFailed: `Request failed: The browser could not complete the request to "${endpoint}" (network or CORS failure).`,
        whatToDo: `This error was triggered intentionally by the Reviewer Demo Control. Select "Retry Search" below to search "${query}" against the live GitHub Search API.`,
        meta: `Failed endpoint: ${endpoint}`,
        httpStatus: null,
      };
    }

    return {
      badge: 'Network Error',
      title: 'Network connection lost or API unreachable',
      whatFailed: `Request failed: Could not reach the GitHub Search API while searching for "${query}".`,
      whatToDo: 'Check your internet connection, VPN, or firewall rules that might block api.github.com, then select "Retry Search" below.',
      meta: `Endpoint: ${endpoint}`,
      httpStatus: null,
    };
  }

  function formatRateLimitWait(resetHeader) {
    if (!resetHeader) return 'about 60 seconds';
    const resetEpochSec = Number.parseInt(resetHeader, 10);
    if (!Number.isFinite(resetEpochSec)) return 'about 60 seconds';

    const remainingSec = Math.max(5, Math.ceil(resetEpochSec - Date.now() / 1000));
    if (remainingSec < 90) {
      return `about ${remainingSec} seconds`;
    }
    const minutes = Math.ceil(remainingSec / 60);
    return `about ${minutes} minutes`;
  }

  /* ========================================================================
     6. Search Orchestration (Main Controller)
     ======================================================================== */
  async function executeSearch(rawQuery, options = {}) {
    const {
      endpoint = GITHUB_SEARCH_ENDPOINT,
      minHoldMs = 0,
      isDemoError = false,
      allowSameWhileLoading = false,
    } = options;

    const query = rawQuery.trim();
    if (!query) {
      showValidationError('Please enter a keyword or qualifier to search public repositories.');
      dom.searchInput.focus();
      return;
    }

    clearValidationError();

    // Guard duplicate identical submission while the exact same search is already in flight
    if (
      appState.status === UI_STATE.LOADING &&
      appState.query === query &&
      !allowSameWhileLoading &&
      !isDemoError &&
      minHoldMs === 0
    ) {
      return;
    }

    // Cancel any previous in-flight request before starting the new one
    abortActiveRequest();

    const controller = new AbortController();
    activeController = controller;
    const requestId = ++activeRequestId;
    let timedOut = false;

    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS + minHoldMs);

    transition({
      status: UI_STATE.LOADING,
      query,
      isDemoHold: minHoldMs > 0,
      isDemoError,
    });

    const url = `${endpoint}?q=${encodeURIComponent(query)}&per_page=${RESULTS_PER_PAGE}`;
    const holdPromise = minHoldMs > 0
      ? abortableDelay(minHoldMs, controller.signal)
      : Promise.resolve();

    try {
      let data;
      try {
        data = await fetchRepositories(url, endpoint, controller.signal);
        await holdPromise;
      } catch (err) {
        // Bail immediately on user cancel or superseded search
        if (isAbortError(err, controller.signal) && !timedOut) {
          throw err;
        }
        // Keep demo loading state visible for the hold window even if fetch errors quickly
        if (minHoldMs > 0 && !controller.signal.aborted) {
          await holdPromise;
        }
        throw err;
      }

      if (requestId !== activeRequestId) return;

      // Distinguish successful 0-result search (EMPTY) from results > 0 (SUCCESS)
      if (data.total_count === 0 || data.items.length === 0) {
        transition({
          status: UI_STATE.EMPTY,
          query,
        });
      } else {
        transition({
          status: UI_STATE.SUCCESS,
          query,
          items: data.items,
          totalCount: data.total_count,
          incompleteResults: Boolean(data.incomplete_results),
        });
      }
    } catch (error) {
      if (requestId !== activeRequestId) return;

      // Ignore aborts triggered by user cancellation or a newer search
      if (isAbortError(error, controller.signal) && !timedOut) {
        return;
      }

      const normalizedError = timedOut ? createAbortError('timeout') : error;

      transition({
        status: UI_STATE.ERROR,
        query,
        isDemoError,
        error: classifyError(normalizedError, { query, isDemoError, endpoint }),
      });
    } finally {
      window.clearTimeout(timeoutId);
      if (activeController === controller) {
        activeController = null;
      }
    }
  }

  function resetToIdle({ clearInput = true, announcement = 'Search cleared.' } = {}) {
    abortActiveRequest();
    activeRequestId += 1;
    clearValidationError();

    if (clearInput) {
      dom.searchInput.value = '';
    }

    transition({
      status: UI_STATE.IDLE,
      query: '',
    });

    announcePolite(announcement);
    dom.searchInput.focus();
  }

  /* ========================================================================
     7. Safe Inline SVG Icon Helpers (No innerHTML)
     ======================================================================== */
  function createSvgIcon(paths, size = 15, className = '') {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);

    for (const def of paths) {
      const el = document.createElementNS(svgNS, def.tag);
      for (const [k, v] of Object.entries(def.attrs)) {
        el.setAttribute(k, v);
      }
      svg.appendChild(el);
    }
    return svg;
  }

  function createExternalLinkIcon() {
    return createSvgIcon(
      [
        { tag: 'path', attrs: { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' } },
        { tag: 'polyline', attrs: { points: '15 3 21 3 21 9' } },
        { tag: 'line', attrs: { x1: '10', y1: '14', x2: '21', y2: '3' } },
      ],
      14,
      'repo-external-icon'
    );
  }

  function createStarIcon() {
    return createSvgIcon([
      {
        tag: 'polygon',
        attrs: {
          points: '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2',
        },
      },
    ]);
  }

  function createForkIcon() {
    return createSvgIcon([
      { tag: 'circle', attrs: { cx: '12', cy: '18', r: '3' } },
      { tag: 'circle', attrs: { cx: '6', cy: '6', r: '3' } },
      { tag: 'circle', attrs: { cx: '18', cy: '6', r: '3' } },
      { tag: 'path', attrs: { d: 'M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9' } },
      { tag: 'path', attrs: { d: 'M12 12v3' } },
    ]);
  }

  function createClockIcon() {
    return createSvgIcon([
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
      { tag: 'polyline', attrs: { points: '12 6 12 12 16 14' } },
    ]);
  }

  /* ========================================================================
     8. Event Listeners
     ======================================================================== */
  dom.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    executeSearch(dom.searchInput.value);
  });

  dom.searchInput.addEventListener('input', () => {
    if (dom.searchInput.value.trim().length > 0) {
      clearValidationError();
    }
    syncFormControls();
  });

  dom.clearButton.addEventListener('click', () => {
    resetToIdle({ clearInput: true, announcement: 'Search cleared.' });
  });

  dom.cancelSearchBtn.addEventListener('click', () => {
    resetToIdle({ clearInput: false, announcement: 'Search cancelled.' });
  });

  dom.emptyResetBtn.addEventListener('click', () => {
    resetToIdle({ clearInput: true, announcement: 'Search cleared.' });
  });

  dom.errorResetBtn.addEventListener('click', () => {
    resetToIdle({ clearInput: true, announcement: 'Search reset to start.' });
  });

  dom.retryButton.addEventListener('click', () => {
    const queryToRetry = dom.searchInput.value.trim() || appState.query || DEMO_DEFAULT_QUERY;
    dom.searchInput.value = queryToRetry;
    // Always retry against the live valid GitHub Search Repositories endpoint
    executeSearch(queryToRetry, {
      endpoint: GITHUB_SEARCH_ENDPOINT,
      allowSameWhileLoading: true,
    });
  });

  // Preset example chips (in Idle and Empty views)
  document.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip[data-query]');
    if (!chip) return;

    const query = chip.dataset.query || '';
    dom.searchInput.value = query;
    executeSearch(query);
  });

  // Reviewer Demo Controls
  dom.demoLoadingBtn.addEventListener('click', () => {
    const existing = dom.searchInput.value.trim();
    const query = existing && existing !== DEMO_EMPTY_QUERY ? existing : DEMO_DEFAULT_QUERY;
    dom.searchInput.value = query;

    executeSearch(query, {
      endpoint: GITHUB_SEARCH_ENDPOINT,
      minHoldMs: DEMO_LOADING_HOLD_MS,
      allowSameWhileLoading: true,
    });
  });

  dom.demoEmptyBtn.addEventListener('click', () => {
    dom.searchInput.value = DEMO_EMPTY_QUERY;

    executeSearch(DEMO_EMPTY_QUERY, {
      endpoint: GITHUB_SEARCH_ENDPOINT,
      allowSameWhileLoading: true,
    });
  });

  dom.demoErrorBtn.addEventListener('click', () => {
    const existing = dom.searchInput.value.trim();
    const query = existing && existing !== DEMO_EMPTY_QUERY ? existing : DEMO_DEFAULT_QUERY;
    dom.searchInput.value = query;

    executeSearch(query, {
      endpoint: DEMO_INVALID_ENDPOINT,
      isDemoError: true,
      allowSameWhileLoading: true,
    });
  });

  /* ========================================================================
     9. Initial Render
     ======================================================================== */
  render(appState);
})();
