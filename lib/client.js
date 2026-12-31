/**
 * Client half of dsh-plugin-provider-disable.
 *
 * Two surfaces, both reading one cached state snapshot fetched from the host
 * route the package's host half mounts on the shared /api channel:
 *
 * 1. Settings → Providers: its own settings page (`settings.section`), one
 *    switch per registered provider. The Models provider-card seat is keyed
 *    and holds one entry per namespace, so this page does not compete with
 *    other plugins for `llm-pi-ai`.
 * 2. The composer model picker: a MutationObserver and a tiny stylesheet hide
 *    every group section whose provider is disabled. The host half still
 *    rejects any request that slips through (stored sessions, subagents),
 *    which is the actual enforcement.
 *
 * Authored in plain ES (no JSX) so the checked-in bundle needs no build step.
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-provider-disable',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')

    const name = 'dsh-plugin-provider-disable'

    /** Host route both the GET snapshot and POST toggle ride. */
    const STATE_PATH = '/api/plugins/provider-disable/state'

    /** Settings navigation id. The icon registration must use the same id. */
    const SECTION_ID = 'provider-disable'

    /** Nav label. Short, and distinct from the Models page that edits keys. */
    const SECTION_LABEL = 'Providers'

    /** After Models (10) and before Agent presets (20). */
    const SECTION_ORDER = 12

    /** Settings namespace whose `providers` dict is the set Models has configured. */
    const PI_AI_NS = 'llm-pi-ai'

    /** Filled in apply. Absent in a composition without settings forms. */
    let configForms

    /** DOM marker the observer sets on a disabled provider's picker section. */
    const DISABLED_ATTR = 'data-provider-disable-off'

    /**
     * Shared snapshot cache. One object so the toggle components and the
     * menu observer always agree; `listeners` is the pub/sub for React.
     */
    const cache = {
      /** @type {{ providers: Array, disabled: string[], updatedAt: string | null } | null} */
      snapshot: null,
      /** @type {string | null} */
      error: null,
      /** Bumped on every publish so a failed fetch still re-renders. */
      revision: 0,
      fetchedAt: 0,
      inflight: null,
      /** @type {Set<() => void>} */
      listeners: new Set(),
    }

    const notify = () => {
      cache.revision += 1
      for (const listener of [...cache.listeners]) {
        try { listener() } catch { /* a dead component must not break the rest */ }
      }
    }

    /**
     * Fetch the snapshot; concurrent callers share one request. Within
     * `minAgeMs` of the last successful fetch, return the cached copy.
     */
    async function fetchState(minAgeMs = 2000) {
      if (cache.snapshot !== null && Date.now() - cache.fetchedAt < minAgeMs) return cache.snapshot
      if (cache.inflight !== null) return cache.inflight
      cache.inflight = (async () => {
        const response = await fetch(STATE_PATH, { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`state fetch failed: ${response.status}`)
        const body = await response.json()
        cache.snapshot = body
        cache.error = null
        cache.fetchedAt = Date.now()
        notify()
        restyle()
        return body
      })()
      try {
        return await cache.inflight
      } catch (error) {
        cache.error = error instanceof Error ? error.message : String(error)
        notify()
        console.warn('dsh-plugin-provider-disable:', error)
        return cache.snapshot
      } finally {
        cache.inflight = null
      }
    }

    /** Toggle one provider and refresh the shared snapshot. */
    async function setProviderDisabled(provider, disabled) {
      const response = await fetch(STATE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ provider, disabled }),
      })
      if (!response.ok) throw new Error(`toggle failed: ${response.status}`)
      cache.snapshot = await response.json()
      cache.error = null
      cache.fetchedAt = Date.now()
      notify()
      restyle()
      return cache.snapshot
    }

    /** React subscription to the shared snapshot. */
    function useRevision() {
      return React.useSyncExternalStore(
        (listener) => {
          cache.listeners.add(listener)
          return () => cache.listeners.delete(listener)
        },
        () => cache.revision,
        () => cache.revision,
      )
    }

    /**
     * Ids the Models page treats as set up inside the pi-ai providers dict.
     * `ready: false` means the forms service has not answered yet — callers
     * must not fall back to the installed catalog.
     * @param {{ ready?: boolean, ids?: Set<string> } | null | undefined} configured
     */
    function isSetUp(provider, configured) {
      const ns = typeof provider?.settingsNs === 'string' ? provider.settingsNs : ''
      if (ns !== PI_AI_NS && ns !== '') return true
      if (configured?.ready === true && configured.ids instanceof Set) return configured.ids.has(provider.id)
      return provider?.active === true
    }

    /**
     * Rows the Settings page lists: the same providers Models has set up.
     * A pi-ai catalog entry with no profile is omitted, including one that is
     * only remembered in the disabled file. Other adapter rows (DeepSeek) stay,
     * because Models shows those whenever their namespace is mounted.
     * @param {{ providers?: Array, disabled?: string[] } | null} snapshot
     * @param {{ ready?: boolean, ids?: Set<string> } | null} [configured]
     * @returns {Array<{ id: string, name: string, disabled: boolean }>}
     */
    function visibleProviders(snapshot, configured) {
      if (snapshot === null || typeof snapshot !== 'object') return []
      const disabledIds = new Set(Array.isArray(snapshot.disabled) ? snapshot.disabled : [])
      const rows = []
      const seen = new Set()
      const providers = Array.isArray(snapshot.providers) ? snapshot.providers : []
      for (const provider of providers) {
        const id = provider?.id
        if (typeof id !== 'string' || id === '' || seen.has(id)) continue
        if (!isSetUp(provider, configured)) continue
        seen.add(id)
        rows.push({
          id,
          name: typeof provider.name === 'string' && provider.name !== '' ? provider.name : id,
          disabled: provider.disabled === true || disabledIds.has(id),
        })
      }
      const rank = (id) => id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2
      rows.sort((left, right) => rank(left.id) - rank(right.id) || left.name.localeCompare(right.name))
      return rows
    }

    /** Subscribe to the pi-ai settings form. A missing service is not ready. */
    function useConfiguredPiAi() {
      let form
      try {
        form = typeof configForms?.get === 'function' ? configForms.get(PI_AI_NS) : undefined
      } catch {
        form = undefined
      }
      const formSnapshot = React.useSyncExternalStore(
        (listener) => (typeof form?.subscribe === 'function' ? form.subscribe(listener) : () => {}),
        () => (typeof form?.getSnapshot === 'function' ? form.getSnapshot() : null),
        () => (typeof form?.getSnapshot === 'function' ? form.getSnapshot() : null),
      )
      if (typeof configForms?.get !== 'function') return { ready: false, ids: null }
      if (formSnapshot == null || formSnapshot.status !== 'ready') return { ready: false, ids: null }
      const providers = formSnapshot.value?.providers
      const ids = providers !== null && typeof providers === 'object' && !Array.isArray(providers)
        ? Object.keys(providers)
        : []
      return { ready: true, ids: new Set(ids) }
    }

    /**
     * Navigation glyph. The shell owns the button and the label; this is bare
     * geometry in currentColor. `active` is unread because the selected row is
     * already marked by the shell.
     * @param {{ size?: number }} props
     */
    function ProviderSectionIcon(props) {
      const edge = Number.isFinite(props?.size) && props.size > 0 ? props.size : 16
      const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }
      return React.createElement('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 16 16',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      React.createElement('path', { ...line, d: 'M8 1.7v4.6' }),
      React.createElement('path', { ...line, d: 'M5.2 3.6a4.6 4.6 0 1 0 5.6 0' }))
    }

    /**
     * Settings → Providers. The shell passes `close`; this page does not leave
     * Settings, so that affordance is unused.
     */
    function ProviderSettingsSection() {
      useRevision()
      const snapshot = cache.snapshot
      const problem = cache.error
      const configured = useConfiguredPiAi()
      const formsPending = typeof configForms?.get === 'function' && configured.ready !== true
      const [query, setQuery] = React.useState('')
      const [busyId, setBusyId] = React.useState('')
      const [rowError, setRowError] = React.useState('')
      React.useEffect(() => {
        let cancelled = false
        void fetchState(0).then(() => {
          if (!cancelled) setRowError('')
        })
        return () => { cancelled = true }
      }, [])
      const rows = visibleProviders(snapshot, configured)
      const needle = query.trim().toLowerCase()
      const shown = needle === ''
        ? rows
        : rows.filter((row) => row.name.toLowerCase().includes(needle) || row.id.toLowerCase().includes(needle))
      const disabledCount = rows.filter((row) => row.disabled).length
      const onToggle = async (row) => {
        setBusyId(row.id)
        setRowError('')
        try {
          await setProviderDisabled(row.id, !row.disabled)
        } catch (error) {
          setRowError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusyId('')
        }
      }
      return React.createElement('section', { className: 'provider-disable-section' },
        React.createElement('div', { className: 'provider-disable-header' },
          React.createElement('h2', { className: 'provider-disable-title' }, 'Providers'),
          React.createElement('p', { className: 'provider-disable-intro' },
            'Turn a provider off without deleting it. Only providers you have set up on the Models page are listed. Keys and endpoints stay there.')),
        problem !== null && snapshot === null
          ? React.createElement('div', { className: 'provider-disable-failure' },
            React.createElement('p', { role: 'alert', className: 'provider-disable-error' }, problem),
            React.createElement('button', {
              type: 'button',
              className: 'provider-disable-retry',
              onClick: () => { void fetchState(0) },
            }, 'Retry'))
          : snapshot === null || formsPending
            ? React.createElement('p', { className: 'provider-disable-empty' }, 'Loading providers…')
            : React.createElement(React.Fragment, null,
              React.createElement('p', { className: 'provider-disable-count' },
                rows.length === 0
                  ? 'No providers are registered.'
                  : disabledCount === 0
                    ? `${rows.length} ${rows.length === 1 ? 'provider' : 'providers'}`
                    : `${rows.length} ${rows.length === 1 ? 'provider' : 'providers'}, ${disabledCount} disabled`),
              rows.length > 8
                ? React.createElement('input', {
                  className: 'provider-disable-filter',
                  type: 'search',
                  value: query,
                  placeholder: 'Filter providers',
                  'aria-label': 'Filter providers',
                  onChange: (event) => setQuery(event.target.value),
                })
                : null,
              rowError !== ''
                ? React.createElement('p', { role: 'alert', className: 'provider-disable-error' }, rowError)
                : null,
              shown.length === 0
                ? React.createElement('p', { className: 'provider-disable-empty' }, 'No providers match.')
                : React.createElement('ul', { className: 'provider-disable-rows' },
                  shown.map((row) => {
                    const busy = busyId === row.id
                    const status = row.disabled ? 'Disabled' : 'Enabled'
                    return React.createElement('li', { key: row.id, className: 'provider-disable-card' },
                      React.createElement('div', { className: 'provider-disable-head' },
                        React.createElement('span', { className: 'provider-disable-identity' },
                          React.createElement('span', { className: 'provider-disable-name' }, row.name),
                          row.name !== row.id
                            ? React.createElement('span', { className: 'provider-disable-id' }, row.id)
                            : null,
                          React.createElement('span', {
                            className: 'provider-disable-status' + (row.disabled ? ' is-off' : ''),
                          }, status)),
                        React.createElement('button', {
                          type: 'button',
                          role: 'switch',
                          className: 'provider-disable-switch',
                          'aria-checked': row.disabled ? 'false' : 'true',
                          'aria-label': `${row.name}, ${status}. ${row.disabled ? 'Enable' : 'Disable'} this provider`,
                          disabled: busy,
                          onClick: () => { void onToggle(row) },
                        }, React.createElement('span', { className: 'provider-disable-thumb' }))),
                      row.disabled
                        ? React.createElement('p', { className: 'provider-disable-note' },
                          'Models are hidden and requests are rejected.')
                        : null)
                  }))))
    }

    // --- Model picker graying ----------------------------------------------
    //
    // The picker is a closed component (no per-group slot), so the visual
    // layer is a stylesheet + attribute toggle. Current harnesses render each
    // group through the shared MenuGroup primitive:
    //
    //   <section role="group" aria-labelledby=":r2m:" data-menu-group="">
    //     <div id=":r2m:" data-menu-group-heading="">DeepSeek</div>
    //
    // `aria-labelledby` is therefore a bare React `useId` with no provider
    // suffix, and the group is identified by its heading TEXT: the label is
    // the provider's `name` (localized only for `deepseek-account`), which is
    // the same string the host snapshot carries. Older harnesses rendered
    // `<useId>-<providerId>` with no heading div, so that suffix test stays as
    // the legacy fallback. An unmatched heading is the picker's localized
    // `deepseek-account` label, and ModelSelect orders that provider first.

    /** @returns {string[]} currently disabled provider ids (empty before first fetch). */
    function disabledIds() {
      return cache.snapshot === null ? [] : cache.snapshot.disabled
    }

    /**
     * Provider id a picker group belongs to, or ''. Identity, in order:
     *
     * 1. The trimmed `[data-menu-group-heading]` text (current MenuGroup), or
     *    the element `aria-labelledby` points at, matched EXACTLY against
     *    `providers[].name`; the group is hidden only when that provider is
     *    disabled.
     * 2. Legacy harness: no heading text, so the old
     *    `aria-labelledby="<useId>-<providerId>"` suffix test — by the LONGEST
     *    `-`-suffix among every known provider id, so one id that is a suffix
     *    of another (`openai` vs `azure-openai`) cannot cross-match.
     * 3. No name match — the localized `DeepSeek 账号` label. ModelSelect
     *    orders the account provider first (`orderModelProviders`), so an
     *    unmatched heading on the menu's FIRST group is `deepseek-account`
     *    whenever the snapshot carries that id.
     * @param {Element} section - a picker `section[role="group"]`.
     */
    function disabledProviderFor(section) {
      const snapshot = cache.snapshot
      if (snapshot === null) return ''
      const labelId = section.getAttribute('aria-labelledby') ?? ''
      const heading = section.querySelector('[data-menu-group-heading]')?.textContent?.trim()
        || (labelId === '' ? '' : document.getElementById(labelId)?.textContent?.trim())
        || ''

      if (heading === '') {
        // Legacy: `<useId>-<providerId>`, longest suffix wins.
        const candidates = new Set(disabledIds())
        for (const provider of snapshot.providers) {
          if (typeof provider?.id === 'string') candidates.add(provider.id)
        }
        let best = ''
        for (const id of candidates) {
          if (id !== '' && id.length > best.length && labelId.endsWith(`-${id}`)) best = id
        }
        return disabledIds().includes(best) ? best : ''
      }

      const named = snapshot.providers.filter((provider) => provider?.name === heading)
      if (named.length > 0) {
        const namedDisabled = named.find((provider) => provider.disabled === true)
        return namedDisabled === undefined ? '' : namedDisabled.id
      }

      // Unmatched heading: only the account group can be identified by
      // position, and only while the snapshot knows the id.
      const account = snapshot.providers.find((provider) => provider?.id === 'deepseek-account')
      if (account === undefined) return ''
      const menu = typeof section.closest === 'function' ? section.closest('[role="menu"]') : null
      const firstGroup = menu === null ? null : menu.querySelector('section[role="group"]')
      if (firstGroup !== section) return ''
      return account.disabled === true ? account.id : ''
    }

    /**
     * (Re)mark every menu section under document. Runs after every relevant
     * DOM mutation.
     *
     * Focus rescue: hiding the section that CONTAINS `document.activeElement`
     * (the picker's drill-in hands focus to the row of the model in use, which
     * sits in the disabled group exactly when its provider was switched off
     * while selected) drops the keyboard onto `<body>`, and the picker's blur
     * handler reads that as "the user left the menu" — the card closes a beat
     * after it opens. Hand focus to a visible row first (the trigger when no
     * visible row exists) while the old row is still displayed, so the blur
     * event lands inside the menu and the card stays open.
     */
    function restyle() {
      const sections = [...document.querySelectorAll('[role="menu"] section[role="group"]')]
      const hiding = sections.filter((section) => disabledProviderFor(section) !== '')
      const focused = document.activeElement
      if (focused !== null && hiding.some((section) => section.contains(focused))) {
        const menu = typeof focused.closest === 'function' ? focused.closest('[role="menu"]') : null
        // Pick a focus target the host keeps on: a model row that lives
        // inside a visible GROUP section. Menu items other plugins inject
        // straight into the menu card (outside any group) are re-created as
        // their owners re-render, and focusing one loses the keyboard again
        // when the replacement lands — the blur then still closes the picker.
        const row = menu === null
          ? null
          : [...menu.querySelectorAll('section[role="group"] [role="menuitemradio"]')]
            .find((button) => !hiding.some((section) => section.contains(button)))
        const trigger = document.querySelector('button[aria-haspopup="menu"][aria-expanded="true"]')
        ;(row ?? trigger)?.focus?.()
      }
      for (const section of sections) {
        if (hiding.includes(section)) section.setAttribute(DISABLED_ATTR, 'true')
        else section.removeAttribute(DISABLED_ATTR)
      }
    }

    /** Stylesheet masking a disabled provider's picker group. */
    const CSS = `
section[${DISABLED_ATTR}] { display: none; }
.provider-disable-section {
  display: flex; flex-direction: column; gap: 24px; max-width: 720px;
  color: var(--dsw-alias-label-primary);
}
.provider-disable-header { display: flex; flex-direction: column; gap: 4px; }
.provider-disable-title {
  margin: 0; font-size: 16px; line-height: 24px; font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.provider-disable-intro {
  margin: 0; font-size: 14px; line-height: 22px;
  color: var(--dsw-alias-label-tertiary);
}
.provider-disable-count, .provider-disable-empty {
  margin: 0; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.provider-disable-filter {
  box-sizing: border-box; width: 100%; height: 32px; padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  font: inherit; font-size: 14px; line-height: 22px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.provider-disable-filter:focus {
  outline: none; border-color: var(--dsw-alias-state-business-primary);
}
.provider-disable-rows {
  list-style: none; margin: 0; padding: 0;
  display: flex; flex-direction: column; gap: 12px;
}
.provider-disable-card {
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  background: var(--dsw-alias-settings-card-fill);
  border-radius: var(--dsw-radius-xl);
  padding: 12px 14px;
  display: flex; flex-direction: column; gap: 8px;
}
.provider-disable-head {
  display: flex; align-items: center; gap: 10px; min-height: 28px;
}
.provider-disable-identity {
  display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; min-width: 0;
}
.provider-disable-name {
  font-size: 14px; line-height: 22px; font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.provider-disable-id {
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary);
}
.provider-disable-status {
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-success-primary);
}
.provider-disable-status.is-off { color: var(--dsw-alias-state-warn-label); }
.provider-disable-note {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.provider-disable-error {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}
.provider-disable-failure { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.provider-disable-retry {
  box-sizing: border-box; height: 32px; padding: 0 12px;
  border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md);
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 20px; cursor: pointer;
}
.provider-disable-switch {
  box-sizing: border-box; position: relative; flex: 0 0 auto;
  width: 36px; height: 20px; margin-left: auto; padding: 2px;
  border: 0; border-radius: 999px; corner-shape: round;
  background: var(--dsw-alias-border-l3); cursor: pointer;
}
.provider-disable-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }
.provider-disable-switch:disabled { cursor: default; opacity: 0.5; }
.provider-disable-switch:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.provider-disable-thumb {
  display: block; width: 16px; height: 16px; border-radius: 50%; corner-shape: round;
  background: var(--dsw-alias-switch-thumb);
  transition: transform 120ms ease;
}
.provider-disable-switch[aria-checked='true'] .provider-disable-thumb {
  background: var(--dsw-alias-label-primary-foreground);
  transform: translateX(16px);
}
@media (prefers-reduced-motion: reduce) {
  .provider-disable-thumb { transition: none; }
}
`

    /** Wire the style element + observer; the returned disposer removes both. */
    function watch() {
      const style = document.createElement('style')
      style.setAttribute('data-plugin', name)
      style.textContent = CSS
      document.head.appendChild(style)
      // Debounce so async group rendering (each provider catalog loads after
      // the menu opens) is caught: restyle re-scans in-menu group sections a
      // beat after any content inside a picker menu changes, not just when the
      // menu element itself is first added.
      let restyleTimer = 0
      const scheduleRestyle = () => {
        if (restyleTimer !== 0) return
        restyleTimer = window.setTimeout(() => {
          restyleTimer = 0
          restyle()
        }, 120)
      }
      // True when the node is part of an open picker menu (itself a role=menu,
      // or a descendant of one, e.g. a model group later filled in async).
      const inPickerMenu = (el) =>
        (typeof el.matches === 'function' && el.matches('[role="menu"]')) ||
        (typeof el.closest === 'function' && (el.closest('[role="menu"]') ?? null) !== null)
      const observer = new MutationObserver((records) => {
        // A picker menu opened: refresh state (cheap when warm), then restyle.
        let sawMenu = false
        for (const record of records) {
          if (record.type !== 'childList') continue
          for (const node of record.addedNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue
            if (inPickerMenu(node)) { scheduleRestyle(); sawMenu = true }
          }
        }
        if (sawMenu) void fetchState().then(() => restyle())
      })
      observer.observe(document.body, { childList: true, subtree: true })
      return () => {
        observer.disconnect()
        style.remove()
      }
    }

    /**
     * Register one settings contribution and return the inject disposer.
     * @param {object} slots
     * @param {string} slotName
     * @param {Function} component
     */
    function registerSection(slots, slotName, component) {
      return slots.inject(slotName, () => slots.register({
        name: slotName,
        id: SECTION_ID,
        order: SECTION_ORDER,
        label: SECTION_LABEL,
      }, component))
    }

    function apply(ctx) {
      // The first fetch fills the page and the picker. Opening the page
      // fetches again, so a provider added later still appears.
      void fetchState()
      // Declared in inject so Cordis actually provides the service. Without
      // that, get() stays empty and the page cannot tell a set-up pi-ai
      // route from the installed catalog.
      configForms = ctx.configForms ?? ctx.get('configForms')
      // `slots` is a declared dependency (see `inject` below), so the Loader
      // only applies this plugin once the renderer provides the service; the
      // guard keeps the picker half alive in a composition without it.
      const slots = ctx.get('slots')
      if (slots !== undefined) {
        ctx.effect(() => registerSection(slots, 'settings.section', ProviderSettingsSection))
        ctx.effect(() => registerSection(slots, 'settings.section.icon', ProviderSectionIcon))
      } else {
        console.warn('dsh-plugin-provider-disable: slots service unavailable; Providers page not registered')
      }
      ctx.effect(watch)
    }

    exports.name = name
    // Wait for the renderer's slot registry: without the declaration this
    // plugin could apply before `slots` exists and silently register nothing.
    exports.inject = ['slots', 'configForms']
    exports.apply = apply
    exports.visibleProviders = visibleProviders
    exports.ProviderSettingsSection = ProviderSettingsSection
    return exports
  },
})
