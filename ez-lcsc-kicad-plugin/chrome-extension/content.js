(() => {
	'use strict';

	// Guard against the content script being injected twice (e.g. by an extension reload).
	if (window.__EZ_LCSC2KICAD_LOADED__) return;
	window.__EZ_LCSC2KICAD_LOADED__ = true;

	const PANEL_ID = 'ezlcsc2kicad-panel';
	const STYLE_ID = 'ezlcsc2kicad-styles';
	const QUICK_BUTTON_ID = 'ezlcsc-quick-import-btn';
	const QUICK_TOAST_ID = 'ezlcsc-quick-toast';
	const DEFAULT_PAGE_SIZE = 5;
	const PAGE_SIZE_OPTIONS = [5, 10, 20];
	let quickToastTimer = null;
	let latestActiveProjects = [];
	let activeProjectsRefreshInFlight = null;
	let activeProjectsPollTimer = null;

	// First match wins. The first selector is the original (old Vuetify) LCSC layout,
	// the following ones cover current layouts and act as safer fallbacks.
	const TARGET_SELECTORS = [
		'#app > div.v-application--wrap > main > div > div > div > div > div.flex-auto',
		'#app .v-application--wrap main .flex-auto',
		'main .flex-auto',
		'#app main .flex-auto'
	];

	let currentCtx = null;
	let ensureTimer = null;
	let ensureInFlight = false;
	let failedTargetAttempts = 0;
	let lastHref = location.href;

	/* -------------------------------------------------------------------------- */
	/* Helpers                                                                    */
	/* -------------------------------------------------------------------------- */

	function getCCode() {
		// Primary source: LCSC's product code spans.
		const codePattern = /^\s*(C\d+)\s*$/;
		const candidateNodes = document.querySelectorAll(
			'span.major2--text, [class*="major2"] span, [class*="major2"]'
		);
		for (const node of candidateNodes) {
			const match = (node.textContent || '').trim().match(codePattern);
			if (match) return match[1];
		}

		// Fallbacks for layout changes: meta tags / page title / URL.
		const metaCandidates = document.querySelectorAll(
			'meta[name="description"], meta[property="og:title"], meta[name="keywords"]'
		);
		for (const meta of metaCandidates) {
			const match = (meta.getAttribute('content') || '').match(/\b(C\d{3,})\b/);
			if (match) return match[1];
		}

		const url = `${location.pathname}${location.search}`;
		const urlMatch = url.match(/(?:^|[^A-Za-z0-9])(C\d+)(?=[^A-Za-z0-9]|$)/);
		if (urlMatch) return urlMatch[1];

		const titleMatch = (document.title || '').match(/\b(C\d{3,})\b/);
		if (titleMatch) return titleMatch[1];

		return undefined;
	}

	function sendMessage(action, data = undefined) {
		return new Promise((resolve, reject) => {
			if (
				typeof chrome === 'undefined' ||
				!chrome.runtime ||
				typeof chrome.runtime.sendMessage !== 'function'
			) {
				reject(new Error('Extension context is unavailable. Reload the page and try again.'));
				return;
			}

			try {
				chrome.runtime.sendMessage({ action, data }, (response) => {
					const lastError = chrome.runtime.lastError;
					if (lastError) {
						reject(new Error(lastError.message || 'Extension messaging failed.'));
						return;
					}
					if (response === null || response === undefined) {
						reject(
							new Error(
								'Could not reach the EZ LCSC2KiCAD desktop connector. Make sure it is running on localhost:3030.'
							)
						);
						return;
					}
					if (typeof response === 'object' && response.error) {
						reject(new Error(String(response.error)));
						return;
					}
					resolve(response);
				});
			} catch (err) {
				reject(err instanceof Error ? err : new Error(String(err)));
			}
		});
	}

	function friendlyError(err, fallback) {
		if (err && typeof err.message === 'string' && err.message.trim()) return err.message;
		return fallback;
	}

	function findProductInfoCard() {
		const selectors = [
			'main [data-anchor-id="inf"]',
			'main [data-spm="inf"]',
			'[data-anchor-id="inf"]',
			'[data-spm="inf"]'
		];
		for (const selector of selectors) {
			let el;
			try {
				el = document.querySelector(selector);
			} catch {
				continue;
			}
			if (el && el.isConnected && !el.closest(`#${PANEL_ID}`)) return el;
		}
		return null;
	}

	function findTargetContainer() {
		if (!document.body || !document.body.isConnected) return null;

		for (const selector of TARGET_SELECTORS) {
			let el;
			try {
				el = document.querySelector(selector);
			} catch {
				continue;
			}
			// Avoid matching one of our own elements.
			if (el && el.isConnected && !el.closest(`#${PANEL_ID}`)) return el;
		}

		// Current LCSC product pages label the product info card. Use its column.
		const infoCard = findProductInfoCard();
		if (infoCard) {
			const container =
				infoCard.closest('.flex-auto') ||
				infoCard.parentElement?.parentElement ||
				infoCard.parentElement;
			if (container && container.isConnected && !container.closest(`#${PANEL_ID}`)) return container;
		}

		return null;
	}

	function isProductPage() {
		// Current LCSC product pages: /product-detail/...
		if (/\/product-detail(?:\/|$)/i.test(location.pathname)) return true;
		// Legacy/alternate product URLs ending with _C1234.html or /C1234.html.
		if (/\/[^/]*_C\d+\.html?$/i.test(location.pathname)) return true;
		if (/\/C\d+\.html?$/i.test(location.pathname)) return true;
		// Product pages on the current layout mark the product info card.
		if (findProductInfoCard()) return true;
		return false;
	}

	function findFallbackContainer() {
		// Last resort so the panel still shows up if LCSC changes their DOM structure again.
		const anchor =
			document.querySelector('main') ||
			document.querySelector('#__next main') ||
			document.querySelector('#app main');
		if (!anchor || !anchor.isConnected) return null;
		return anchor;
	}

	function injectStyles() {
		if (document.getElementById(STYLE_ID)) return;
		const style = document.createElement('style');
		style.id = STYLE_ID;
		style.textContent = `${PANEL_CSS}\n${QUICK_CSS}`;
		(document.head || document.documentElement).appendChild(style);
	}

	/* -------------------------------------------------------------------------- */
	/* Panel lifecycle                                                            */
	/* -------------------------------------------------------------------------- */

	function scheduleEnsure(delay = 200) {
		if (ensureTimer !== null) return;
		ensureTimer = setTimeout(() => {
			ensureTimer = null;
			ensurePanel();
		}, delay);
	}

	function ensurePanel() {
		if (!document.body || !document.body.isConnected) {
			scheduleEnsure(300);
			return;
		}

		if (!isProductPage()) {
			const stalePanel = document.getElementById(PANEL_ID);
			if (stalePanel) {
				stalePanel.remove();
				currentCtx = null;
			}
			removeQuickImport();
			failedTargetAttempts = 0;
			return;
		}

		ensureQuickImport();

		const existing = document.getElementById(PANEL_ID);
		if (existing && existing.isConnected) {
			failedTargetAttempts = 0;
			if (location.href !== lastHref) {
				lastHref = location.href;
				if (currentCtx && currentCtx.panel === existing) {
					updatePartBadge(currentCtx, getCCode());
				}
			}
			return;
		}

		if (existing && !existing.isConnected) {
			existing.remove();
			currentCtx = null;
		}

		if (ensureInFlight) return;

		let target = findTargetContainer();
		if (!target) {
			failedTargetAttempts += 1;
			if (failedTargetAttempts >= 6) {
				target = findFallbackContainer();
			}
		}

		if (!target) {
			// Retry with a small backoff, but don't poll forever on non-product pages.
			// The MutationObserver will still wake us up on later DOM changes.
			if (failedTargetAttempts < 10) {
				scheduleEnsure(Math.min(2000, 250 * failedTargetAttempts));
			}
			return;
		}

		failedTargetAttempts = 0;
		ensureInFlight = true;
		let ctx = null;
		try {
			ctx = mountPanel(target);
		} catch (err) {
			console.error('[EZ LCSC2KiCAD] Failed to render project panel:', err);
		} finally {
			ensureInFlight = false;
		}

		if (!ctx) {
			scheduleEnsure(400);
			return;
		}

		loadProjects(ctx);
	}

	function mountPanel(target) {
		injectStyles();

		const panel = buildPanel();
		let inserted = false;

		// Current LCSC layout: place the panel directly below the initial product
		// section and before the "Products Specifications" section.
		// LCSC uses either data-anchor-id="inf" or data-spm="inf" depending on the page version.
		const infoCard = findProductInfoCard();
		if (infoCard && infoCard.parentElement) {
			try {
				infoCard.parentElement.insertBefore(panel, infoCard.nextElementSibling);
				inserted = panel.isConnected;
			} catch {
				// Fall through to the generic target placement below.
			}
		}

		if (!inserted) {
			try {
				// Legacy LCSC layout: place the panel after the first element child.
				// Using `children` instead of `childNodes` ignores whitespace/text nodes.
				const referenceNode = target.children.length > 1 ? target.children[1] : null;
				if (referenceNode) {
					target.insertBefore(panel, referenceNode);
				} else {
					target.appendChild(panel);
				}
				inserted = panel.isConnected;
			} catch (err) {
				console.error('[EZ LCSC2KiCAD] Could not insert panel into page:', err);
				try {
					target.appendChild(panel);
					inserted = panel.isConnected;
				} catch {
					inserted = false;
				}
			}
		}

		if (!inserted) return null;

		const refs = {};
		panel.querySelectorAll('[data-ezlcsc]').forEach((node) => {
			refs[node.getAttribute('data-ezlcsc')] = node;
		});

		const ctx = {
			panel,
			refs,
			projects: [],
			activeProjects: [],
			query: '',
			page: 1,
			pageSize: DEFAULT_PAGE_SIZE,
			loading: true,
			error: null,
			loadSeq: 0,
			statusTimer: null,
			createInFlight: false
		};

		currentCtx = ctx;
		lastHref = location.href;
		bindPanelEvents(ctx);
		refs.search.value = '';
		refs.pageSize.value = String(ctx.pageSize);
		updatePartBadge(ctx, getCCode());
		render(ctx);
		return ctx;
	}

	/* -------------------------------------------------------------------------- */
	/* DOM construction                                                           */
	/* -------------------------------------------------------------------------- */

	function buildPanel() {
		const panel = document.createElement('section');
		panel.id = PANEL_ID;
		panel.className = 'ezlcsc-panel';
		panel.setAttribute('aria-label', 'EZ LCSC2KiCAD projects');
		panel.innerHTML = `
			<div class="ezlcsc-header">
				<div class="ezlcsc-brand">
					<div class="ezlcsc-logo" aria-hidden="true">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
							<rect x="6" y="6" width="12" height="12" rx="2"></rect>
							<path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"></path>
						</svg>
					</div>
					<div class="ezlcsc-heading">
						<div class="ezlcsc-title-row">
							<h3 class="ezlcsc-title">EZ LCSC2KiCAD</h3>
							<span class="ezlcsc-part-badge" data-ezlcsc="partBadge" hidden></span>
						</div>
						<p class="ezlcsc-subtitle">Add this LCSC part to a KiCad project</p>
					</div>
				</div>
				<button type="button" class="ezlcsc-btn ezlcsc-btn-primary" data-ezlcsc="createBtn">
					<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
						<path d="M12 5v14M5 12h14"></path>
					</svg>
					<span data-ezlcsc="createBtnLabel">New Project</span>
				</button>
			</div>
			<div class="ezlcsc-toolbar" data-ezlcsc="toolbar" hidden>
				<div class="ezlcsc-search">
					<svg class="ezlcsc-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
						<circle cx="11" cy="11" r="7"></circle>
						<path d="m20 20-3.5-3.5"></path>
					</svg>
					<input
						type="text"
						data-ezlcsc="search"
						placeholder="Search projects..."
						aria-label="Search projects"
						autocomplete="off"
						spellcheck="false"
					/>
					<button
						type="button"
						class="ezlcsc-search-clear"
						data-ezlcsc="searchClear"
						aria-label="Clear search"
						hidden
					>
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
							<path d="M6 6l12 12M18 6 6 18"></path>
						</svg>
					</button>
				</div>
				<span class="ezlcsc-count" data-ezlcsc="count"></span>
			</div>
			<div class="ezlcsc-status" data-ezlcsc="status" role="status" hidden></div>
			<div data-ezlcsc="body"></div>
			<div class="ezlcsc-footer" data-ezlcsc="footer" hidden>
				<label class="ezlcsc-page-size">
					Rows per page
					<select data-ezlcsc="pageSize" aria-label="Rows per page">
						${PAGE_SIZE_OPTIONS.map((size) => `<option value="${size}">${size}</option>`).join('')}
					</select>
				</label>
				<div class="ezlcsc-pagination">
					<span class="ezlcsc-range" data-ezlcsc="range"></span>
					<span class="ezlcsc-page-info" data-ezlcsc="pageInfo"></span>
					<div class="ezlcsc-page-buttons">
						<button
							type="button"
							class="ezlcsc-btn ezlcsc-btn-ghost ezlcsc-btn-icon"
							data-ezlcsc="prev"
							aria-label="Previous page"
						>
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="m15 18-6-6 6-6"></path>
							</svg>
						</button>
						<button
							type="button"
							class="ezlcsc-btn ezlcsc-btn-ghost ezlcsc-btn-icon"
							data-ezlcsc="next"
							aria-label="Next page"
						>
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="m9 18 6-6-6-6"></path>
							</svg>
						</button>
					</div>
				</div>
			</div>
		`;
		return panel;
	}

	function bindPanelEvents(ctx) {
		const { refs } = ctx;

		refs.createBtn.addEventListener('click', () => handleCreateProject(ctx));

		refs.search.addEventListener('input', () => {
			ctx.query = refs.search.value;
			ctx.page = 1;
			renderProjects(ctx);
		});

		refs.searchClear.addEventListener('click', () => {
			refs.search.value = '';
			ctx.query = '';
			ctx.page = 1;
			renderProjects(ctx);
			refs.search.focus();
		});

		refs.pageSize.addEventListener('change', () => {
			const size = Number(refs.pageSize.value);
			ctx.pageSize = PAGE_SIZE_OPTIONS.includes(size) ? size : DEFAULT_PAGE_SIZE;
			ctx.page = 1;
			renderProjects(ctx);
		});

		refs.prev.addEventListener('click', () => {
			if (ctx.page > 1) {
				ctx.page -= 1;
				renderProjects(ctx);
			}
		});

		refs.next.addEventListener('click', () => {
			const totalPages = Math.max(1, Math.ceil(getFilteredProjects(ctx).length / ctx.pageSize));
			if (ctx.page < totalPages) {
				ctx.page += 1;
				renderProjects(ctx);
			}
		});
	}

	/* -------------------------------------------------------------------------- */
	/* Rendering                                                                  */
	/* -------------------------------------------------------------------------- */

	function updatePartBadge(ctx, code) {
		if (!ctx || ctx !== currentCtx || !ctx.refs.partBadge) return;
		if (code) {
			ctx.refs.partBadge.textContent = code;
			ctx.refs.partBadge.hidden = false;
		} else {
			ctx.refs.partBadge.textContent = '';
			ctx.refs.partBadge.hidden = true;
		}
	}

	function setStatus(ctx, type, message) {
		if (!ctx || ctx !== currentCtx) return;
		clearTimeout(ctx.statusTimer);
		const statusEl = ctx.refs.status;

		if (!message) {
			statusEl.hidden = true;
			statusEl.textContent = '';
			statusEl.className = 'ezlcsc-status';
			return;
		}

		statusEl.hidden = false;
		statusEl.className = `ezlcsc-status ezlcsc-status-${type}`;
		statusEl.textContent = message;

		const ttl = type === 'error' ? 9000 : 4500;
		ctx.statusTimer = setTimeout(() => {
			if (currentCtx === ctx) setStatus(ctx, 'info', '');
		}, ttl);
	}

	function getFilteredProjects(ctx) {
		const query = ctx.query.trim().toLowerCase();
		let filtered = !query
			? ctx.projects.slice()
			: ctx.projects.filter((project) => {
					const haystack =
						`${project.proj_name ?? ''} ${project.dir ?? ''} ${project.id ?? ''}`.toLowerCase();
					return haystack.includes(query);
				});

		const activeProjects = Array.isArray(ctx.activeProjects) ? ctx.activeProjects : [];
		const activeOrder = new Map();
		activeProjects.forEach((project, index) => {
			if (project && project.id !== undefined && project.id !== null) {
				activeOrder.set(String(project.id), index);
			}
		});
		if (activeOrder.size > 0) {
			filtered.sort((a, b) => {
				const rankA = activeOrder.has(String(a.id)) ? activeOrder.get(String(a.id)) : Infinity;
				const rankB = activeOrder.has(String(b.id)) ? activeOrder.get(String(b.id)) : Infinity;
				if (rankA === rankB) return 0;
				return rankA < rankB ? -1 : 1;
			});
		}
		return filtered;
	}

	function render(ctx) {
		if (!ctx || ctx !== currentCtx) return;

		const { refs } = ctx;
		refs.createBtn.disabled = ctx.createInFlight;
		refs.createBtnLabel.textContent = ctx.createInFlight ? 'Select a folder...' : 'New Project';

		renderProjects(ctx);
	}

	function renderProjects(ctx) {
		if (!ctx || ctx !== currentCtx || !ctx.panel.isConnected) return;

		const { refs } = ctx;
		const body = refs.body;
		const total = ctx.projects.length;
		const filtered = getFilteredProjects(ctx);
		const hasProjects = !ctx.loading && !ctx.error && total > 0;

		refs.toolbar.hidden = !hasProjects;
		if (hasProjects) {
			refs.searchClear.hidden = !ctx.query;
			refs.count.textContent = ctx.query.trim()
				? `${filtered.length} of ${total} project${total === 1 ? '' : 's'}`
				: `${total} project${total === 1 ? '' : 's'}`;
		}

		body.replaceChildren();
		refs.footer.hidden = true;

		if (ctx.loading) {
			body.appendChild(createLoadingState());
			return;
		}

		if (ctx.error) {
			body.appendChild(createErrorState(ctx));
			return;
		}

		if (total === 0) {
			body.appendChild(
				createMessageState(
					'No projects yet',
					'Create a project to start adding LCSC parts to it.',
					null
				)
			);
			return;
		}

		if (filtered.length === 0) {
			body.appendChild(
				createMessageState(
					'No matching projects',
					`Nothing matches "${ctx.query.trim()}".`,
					{
						label: 'Clear search',
						onClick: () => {
							refs.search.value = '';
							ctx.query = '';
							ctx.page = 1;
							renderProjects(ctx);
							refs.search.focus();
						}
					}
				)
			);
			return;
		}

		const totalPages = Math.max(1, Math.ceil(filtered.length / ctx.pageSize));
		ctx.page = Math.min(Math.max(1, ctx.page), totalPages);

		const start = (ctx.page - 1) * ctx.pageSize;
		const pageItems = filtered.slice(start, start + ctx.pageSize);
		const end = start + pageItems.length;

		body.appendChild(buildTable(ctx, pageItems));

		refs.footer.hidden = false;
		refs.range.textContent = `Showing ${start + 1}-${end} of ${filtered.length}`;
		refs.pageInfo.textContent = `Page ${ctx.page} of ${totalPages}`;
		refs.prev.disabled = ctx.page <= 1;
		refs.next.disabled = ctx.page >= totalPages;
	}

	function createLoadingState() {
		const wrap = document.createElement('div');
		wrap.className = 'ezlcsc-state';

		const spinner = document.createElement('div');
		spinner.className = 'ezlcsc-spinner';
		spinner.setAttribute('aria-hidden', 'true');

		const text = document.createElement('div');
		text.className = 'ezlcsc-state-title';
		text.textContent = 'Loading projects...';

		wrap.append(spinner, text);
		return wrap;
	}

	function createErrorState(ctx) {
		const wrap = document.createElement('div');
		wrap.className = 'ezlcsc-state ezlcsc-state-error';

		const title = document.createElement('div');
		title.className = 'ezlcsc-state-title';
		title.textContent = 'Could not load projects';

		const description = document.createElement('div');
		description.className = 'ezlcsc-state-text';
		description.textContent = ctx.error;

		const retry = document.createElement('button');
		retry.type = 'button';
		retry.className = 'ezlcsc-btn ezlcsc-btn-soft ezlcsc-btn-sm';
		retry.textContent = 'Try again';
		retry.addEventListener('click', () => loadProjects(ctx));

		wrap.append(title, description, retry);
		return wrap;
	}

	function createMessageState(titleText, descriptionText, action) {
		const wrap = document.createElement('div');
		wrap.className = 'ezlcsc-state';

		const title = document.createElement('div');
		title.className = 'ezlcsc-state-title';
		title.textContent = titleText;

		const description = document.createElement('div');
		description.className = 'ezlcsc-state-text';
		description.textContent = descriptionText;

		wrap.append(title, description);

		if (action) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'ezlcsc-btn ezlcsc-btn-soft ezlcsc-btn-sm';
			button.textContent = action.label;
			button.addEventListener('click', action.onClick);
			wrap.appendChild(button);
		}

		return wrap;
	}

	function buildTable(ctx, rows) {
		const wrapper = document.createElement('div');
		wrapper.className = 'ezlcsc-table-wrap';

		const table = document.createElement('table');
		table.className = 'ezlcsc-table';

		const thead = document.createElement('thead');
		const headRow = document.createElement('tr');

		const nameHead = document.createElement('th');
		nameHead.textContent = 'Project';
		nameHead.scope = 'col';

		const actionsHead = document.createElement('th');
		actionsHead.textContent = 'Actions';
		actionsHead.scope = 'col';
		actionsHead.className = 'ezlcsc-col-actions';

		headRow.append(nameHead, actionsHead);
		thead.appendChild(headRow);

		const tbody = document.createElement('tbody');
		const activeIds = new Set(
			(Array.isArray(ctx.activeProjects) ? ctx.activeProjects : [])
				.filter((project) => project && project.id !== undefined && project.id !== null)
				.map((project) => String(project.id))
		);
		for (const project of rows) {
			const row = document.createElement('tr');
			const isActive = activeIds.has(String(project.id));
			if (isActive) row.className = 'ezlcsc-row-active';

			const nameCell = document.createElement('td');
			const nameRow = document.createElement('div');
			nameRow.className = 'ezlcsc-project-name-row';

			const nameEl = document.createElement('div');
			nameEl.className = 'ezlcsc-project-name';
			nameEl.textContent = String(project.proj_name ?? 'Untitled project');
			nameRow.appendChild(nameEl);

			if (isActive) {
				const badge = document.createElement('span');
				badge.className = 'ezlcsc-active-badge';
				badge.textContent = 'Open in KiCad';
				nameRow.appendChild(badge);
			}
			nameCell.appendChild(nameRow);

			if (project.dir) {
				const pathEl = document.createElement('div');
				pathEl.className = 'ezlcsc-project-meta';
				pathEl.textContent = String(project.dir);
				pathEl.title = String(project.dir);
				nameCell.appendChild(pathEl);
			}

			const actionsCell = document.createElement('td');
			actionsCell.className = 'ezlcsc-col-actions';
			const actionsEl = document.createElement('div');
			actionsEl.className = 'ezlcsc-actions';

			const addBtn = document.createElement('button');
			addBtn.type = 'button';
			addBtn.className = 'ezlcsc-btn ezlcsc-btn-soft ezlcsc-btn-sm';
			const addLabel = document.createElement('span');
			addLabel.textContent = 'Add to project';
			addBtn.appendChild(addLabel);
			addBtn.addEventListener('click', () => handleAdd(ctx, project, addBtn, addLabel));

			const removeBtn = document.createElement('button');
			removeBtn.type = 'button';
			removeBtn.className = 'ezlcsc-btn ezlcsc-btn-danger-ghost ezlcsc-btn-sm';
			removeBtn.title = 'Remove project from the list (project files are not deleted)';
			const removeLabel = document.createElement('span');
			removeLabel.textContent = 'Remove';
			removeBtn.appendChild(removeLabel);
			removeBtn.addEventListener('click', () => handleRemove(ctx, project, removeBtn, removeLabel));

			actionsEl.append(addBtn, removeBtn);
			actionsCell.appendChild(actionsEl);

			row.append(nameCell, actionsCell);
			tbody.appendChild(row);
		}

		table.append(thead, tbody);
		wrapper.appendChild(table);
		return wrapper;
	}

	/* -------------------------------------------------------------------------- */
	/* Actions                                                                    */
	/* -------------------------------------------------------------------------- */

	async function loadProjects(ctx) {
		if (!ctx || ctx !== currentCtx) return;

		const seq = ++ctx.loadSeq;
		ctx.loading = true;
		ctx.error = null;
		render(ctx);

		try {
			const response = await sendMessage('getProjectList');
			const activeResponse = await sendMessage('getActiveProjects').catch(
				() => latestActiveProjects
			);
			if (ctx !== currentCtx || seq !== ctx.loadSeq || !ctx.panel.isConnected) return;

			ctx.projects = Array.isArray(response)
				? response.filter((project) => project && project.id !== undefined && project.id !== null)
				: [];
			const activeList = Array.isArray(activeResponse)
				? activeResponse.filter(
						(project) => project && project.id !== undefined && project.id !== null
					)
				: [];
			ctx.activeProjects = activeList;
			latestActiveProjects = activeList;
			const quickButton = document.getElementById(QUICK_BUTTON_ID);
			if (quickButton) applyQuickButtonState(quickButton, activeList);
			ctx.loading = false;
			ctx.error = null;
			render(ctx);
		} catch (err) {
			if (ctx !== currentCtx || seq !== ctx.loadSeq || !ctx.panel.isConnected) return;
			ctx.loading = false;
			ctx.error = friendlyError(err, 'Failed to load projects from the desktop connector.');
			render(ctx);
		}
	}

	async function handleAdd(ctx, project, button, labelEl) {
		if (!ctx || ctx !== currentCtx) return;

		const code = getCCode();
		if (!code) {
			updatePartBadge(ctx, null);
			setStatus(ctx, 'error', 'Could not detect the LCSC part number on this page.');
			return;
		}
		updatePartBadge(ctx, code);

		button.disabled = true;
		labelEl.textContent = 'Adding...';

		try {
			await sendMessage('add2Project', { c: code, id: project.id });
			if (ctx !== currentCtx) return;
			setStatus(ctx, 'success', `${code} added to "${project.proj_name}".`);
		} catch (err) {
			if (ctx !== currentCtx) return;
			setStatus(
				ctx,
				'error',
				friendlyError(err, `Could not add ${code} to "${project.proj_name}".`)
			);
		} finally {
			if (button.isConnected) {
				button.disabled = false;
				labelEl.textContent = 'Add to project';
			}
		}
	}

	async function handleRemove(ctx, project, button, labelEl) {
		if (!ctx || ctx !== currentCtx) return;

		button.disabled = true;
		labelEl.textContent = 'Removing...';

		try {
			await sendMessage('removeProject', { id: project.id });
			if (ctx !== currentCtx) return;

			ctx.projects = ctx.projects.filter((item) => String(item.id) !== String(project.id));
			setStatus(ctx, 'success', `Removed "${project.proj_name}" from the project list.`);
			render(ctx);
		} catch (err) {
			if (ctx !== currentCtx) return;
			setStatus(
				ctx,
				'error',
				friendlyError(err, `Could not remove "${project.proj_name}" from the list.`)
			);
			if (button.isConnected) {
				button.disabled = false;
				labelEl.textContent = 'Remove';
			}
		}
	}

	async function handleCreateProject(ctx) {
		if (!ctx || ctx !== currentCtx || ctx.createInFlight) return;

		ctx.createInFlight = true;
		render(ctx);
		setStatus(ctx, 'info', 'Choose a project folder in the desktop connector window.');

		try {
			await sendMessage('createNewProject');
			if (ctx !== currentCtx) return;
			ctx.createInFlight = false;
			setStatus(ctx, 'success', 'Project added to the list.');
			await loadProjects(ctx);
		} catch (err) {
			if (ctx !== currentCtx) return;
			ctx.createInFlight = false;
			setStatus(ctx, 'error', friendlyError(err, 'Could not create the project.'));
			render(ctx);
		} finally {
			if (ctx === currentCtx) {
				ctx.createInFlight = false;
				render(ctx);
			}
		}
	}

	/* -------------------------------------------------------------------------- */
	/* Quick Import next to C#####                                                */
	/* -------------------------------------------------------------------------- */

	function isExactCodeElement(el, code) {
		return (
			el &&
			el.children.length === 0 &&
			(el.textContent || '').trim() === code
		);
	}

	function findPartCodeElement(code) {
		if (!code) return null;
		const infoCard = findProductInfoCard();
		const scope = infoCard || document;

		// Current LCSC product table has a "LCSC Part #" row.
		for (const labelCell of scope.querySelectorAll('td, th, dt')) {
			const label = (labelCell.textContent || '').replace(/\s+/g, ' ').trim();
			if (/^LCSC Part(?:\s*(?:#|Number))?\s*:?$/i.test(label)) {
				const valueCell = labelCell.nextElementSibling;
				if (valueCell) {
					if (isExactCodeElement(valueCell, code)) return valueCell;
					const match = Array.from(valueCell.querySelectorAll('*')).find((el) =>
						isExactCodeElement(el, code)
					);
					if (match) return match;
				}
			}
		}

		const selectors = [
			'span.major2--text',
			'.text-major2',
			'[class*="text-major2"]',
			'[class*="major2"] span',
			'[class*="major2"]'
		];
		const roots = scope === document ? [document] : [scope, document];
		for (const root of roots) {
			for (const selector of selectors) {
				let nodes = [];
				try {
					nodes = root.querySelectorAll(selector);
				} catch {
					continue;
				}
				for (const node of nodes) {
					if (node.closest(`#${PANEL_ID}`) || node.closest(`#${QUICK_BUTTON_ID}`)) continue;
					if (isExactCodeElement(node, code)) return node;
				}
			}
		}

		if (infoCard) {
			for (const node of infoCard.querySelectorAll('span, a, strong, b, p')) {
				if (isExactCodeElement(node, code)) return node;
			}
		}
		return null;
	}

	function removeQuickImport() {
		const button = document.getElementById(QUICK_BUTTON_ID);
		if (button) button.remove();
	}

	function applyQuickButtonState(button, projects) {
		if (!button) return;
		const activeProjects = Array.isArray(projects) ? projects : [];
		const code = button.dataset.ezlcscCode || '';
		const multiple = activeProjects.length > 1;
		let tooltip;
		if (multiple) {
			tooltip =
				'Quick Import only works when a single KiCad project is open. Use the project list below to choose a project.';
		} else if (activeProjects.length === 1) {
			tooltip = `Quick import ${code} into ${activeProjects[0].proj_name || 'the open KiCad project'}`;
		} else {
			tooltip = `Quick import ${code} into the project open in KiCad`;
		}
		button.classList.toggle('is-multi', multiple);
		button.setAttribute('aria-disabled', multiple ? 'true' : 'false');
		button.title = tooltip;
		button.dataset.ezlcscTooltip = tooltip;
	}

	function applyActiveProjectsToPanel(projects) {
		if (!currentCtx) return;
		const before = (currentCtx.activeProjects || [])
			.map((project) => String(project.id))
			.join(',');
		const after = projects.map((project) => String(project.id)).join(',');
		if (before === after) return;
		const known = new Set((currentCtx.projects || []).map((project) => String(project.id)));
		const missingProject = projects.some((project) => !known.has(String(project.id)));
		if (missingProject) {
			loadProjects(currentCtx);
		} else {
			currentCtx.activeProjects = projects;
			renderProjects(currentCtx);
		}
	}

	async function refreshActiveProjectsState() {
		if (activeProjectsRefreshInFlight) return activeProjectsRefreshInFlight;
		activeProjectsRefreshInFlight = (async () => {
			try {
				const response = await sendMessage('getActiveProjects');
				const projects = Array.isArray(response)
					? response.filter(
							(project) => project && project.id !== undefined && project.id !== null
						)
					: [];
				latestActiveProjects = projects;
				const button = document.getElementById(QUICK_BUTTON_ID);
				if (button) applyQuickButtonState(button, projects);
				applyActiveProjectsToPanel(projects);
				return projects;
			} catch {
				return latestActiveProjects;
			} finally {
				activeProjectsRefreshInFlight = null;
			}
		})();
		return activeProjectsRefreshInFlight;
	}

	function buildQuickButton(code, target) {
		const button = document.createElement('button');
		button.type = 'button';
		button.id = QUICK_BUTTON_ID;
		button.className = 'ezlcsc-quick-import-btn';
		button.dataset.ezlcscQuick = 'true';
		button.dataset.ezlcscCode = code;
		button.innerHTML = `
			<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M13 2 4 14h6l-1 8 10-12h-7l1-8z"></path>
			</svg>
			<span class="ezlcsc-quick-label">Quick Import</span>
		`;
		button._ezlcscTarget = target;
		applyQuickButtonState(button, latestActiveProjects);
		button.addEventListener('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			handleQuickImport(button, code);
		});
		return button;
	}

	function ensureQuickImport() {
		if (!isProductPage()) {
			removeQuickImport();
			return;
		}
		const code = getCCode();
		if (!code) {
			removeQuickImport();
			return;
		}
		const target = findPartCodeElement(code);
		if (!target) {
			removeQuickImport();
			return;
		}

		let button = document.getElementById(QUICK_BUTTON_ID);
		if (
			button &&
			button.isConnected &&
			button._ezlcscTarget === target &&
			button.dataset.ezlcscCode === code
		) {
			applyQuickButtonState(button, latestActiveProjects);
			return;
		}
		if (button) button.remove();

		injectStyles();
		button = buildQuickButton(code, target);
		try {
			target.insertAdjacentElement('afterend', button);
		} catch {
			if (target.parentElement) {
				target.parentElement.insertBefore(button, target.nextSibling);
			}
		}
		refreshActiveProjectsState();
	}

	function showQuickToast(type, message) {
		if (!document.body && !document.documentElement) return;
		injectStyles();
		let toast = document.getElementById(QUICK_TOAST_ID);
		if (!toast) {
			toast = document.createElement('div');
			toast.id = QUICK_TOAST_ID;
			toast.setAttribute('role', 'status');
			toast.setAttribute('aria-live', 'polite');
			(document.body || document.documentElement).appendChild(toast);
		}
		toast.className = `ezlcsc-toast ezlcsc-toast-${type} ezlcsc-toast-visible`;
		toast.textContent = message;
		clearTimeout(quickToastTimer);
		quickToastTimer = setTimeout(
			() => {
				if (toast.isConnected) toast.classList.remove('ezlcsc-toast-visible');
			},
			type === 'error' ? 5000 : 3500
		);
	}

	async function handleQuickImport(button, code) {
		if (!button || button.dataset.busy === '1') return;

		let projects;
		try {
			const response = await sendMessage('getActiveProjects');
			projects = Array.isArray(response)
				? response.filter(
						(project) => project && project.id !== undefined && project.id !== null
					)
				: [];
		} catch (err) {
			showQuickToast(
				'error',
				friendlyError(err, 'Could not reach the EZ LCSC desktop connector.')
			);
			return;
		}

		latestActiveProjects = projects;
		applyQuickButtonState(button, projects);
		applyActiveProjectsToPanel(projects);

		if (projects.length > 1) {
			showQuickToast(
				'error',
				'Quick Import only works when a single KiCad project is open. Use the project list below to choose a project.'
			);
			return;
		}

		clearTimeout(button._ezlcscResetTimer);
		button.dataset.busy = '1';
		button.disabled = true;
		button.classList.remove('is-success', 'is-error');
		const label = button.querySelector('.ezlcsc-quick-label');
		const setLabel = (text) => {
			if (label) label.textContent = text;
		};
		setLabel('Importing...');

		try {
			const active = projects[0] || null;
			if (!active) {
				throw new Error(
					'No KiCad project is open. Open a schematic and click EZ LCSC2KiCAD in KiCad first.'
				);
			}
			await sendMessage('add2Project', { c: code, id: active.id });
			button.classList.add('is-success');
			setLabel('Imported');
			showQuickToast('success', `${code} imported into ${active.proj_name}`);
			if (currentCtx) {
				currentCtx.activeProjects = projects;
				loadProjects(currentCtx);
			}
		} catch (err) {
			button.classList.add('is-error');
			setLabel('Retry');
			showQuickToast(
				'error',
				friendlyError(err, `Could not import ${code} into the open KiCad project.`)
			);
		} finally {
			delete button.dataset.busy;
			button.disabled = false;
			button._ezlcscResetTimer = setTimeout(
				() => {
					if (!button.isConnected) return;
					button.classList.remove('is-success', 'is-error');
					setLabel('Quick Import');
				},
				3000
			);
		}
	}

	/* -------------------------------------------------------------------------- */
	/* Styles                                                                     */
	/* -------------------------------------------------------------------------- */

	const PANEL_CSS = `
		#${PANEL_ID}.ezlcsc-panel {
			--ez-blue: #2563eb;
			--ez-blue-dark: #1d4ed8;
			--ez-ink: #0f172a;
			--ez-muted: #64748b;
			--ez-border: #e2e8f0;
			--ez-soft: #f8fafc;
			box-sizing: border-box;
			display: block !important;
			position: relative;
			width: 100%;
			max-width: 100%;
			margin: 20px 0;
			padding: 0;
			background: #ffffff;
			border: 1px solid var(--ez-border);
			border-radius: 14px;
			box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04), 0 10px 28px rgba(15, 23, 42, 0.07);
			color: var(--ez-ink);
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
			font-size: 14px;
			font-weight: 400;
			line-height: 1.45;
			letter-spacing: normal;
			text-align: left;
			text-transform: none;
			overflow: hidden;
		}
		#${PANEL_ID}.ezlcsc-panel *,
		#${PANEL_ID}.ezlcsc-panel *::before,
		#${PANEL_ID}.ezlcsc-panel *::after {
			box-sizing: border-box;
		}
		#${PANEL_ID} .ezlcsc-header {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 16px;
			flex-wrap: wrap;
			padding: 16px 20px;
			background: linear-gradient(180deg, #ffffff 0%, #fbfdff 100%);
			border-bottom: 1px solid #eef2f7;
		}
		#${PANEL_ID} .ezlcsc-brand {
			display: flex;
			align-items: center;
			gap: 12px;
			min-width: 0;
		}
		#${PANEL_ID} .ezlcsc-logo {
			display: flex;
			align-items: center;
			justify-content: center;
			flex: 0 0 auto;
			width: 40px;
			height: 40px;
			border-radius: 10px;
			background: #eff6ff;
			border: 1px solid #dbeafe;
			color: var(--ez-blue);
		}
		#${PANEL_ID} .ezlcsc-logo svg {
			width: 22px;
			height: 22px;
			display: block;
		}
		#${PANEL_ID} .ezlcsc-heading {
			min-width: 0;
		}
		#${PANEL_ID} .ezlcsc-title-row {
			display: flex;
			align-items: center;
			gap: 8px;
			flex-wrap: wrap;
		}
		#${PANEL_ID} .ezlcsc-title {
			margin: 0;
			padding: 0;
			color: var(--ez-ink);
			font-size: 15px;
			font-weight: 700;
			line-height: 1.3;
			letter-spacing: -0.01em;
		}
		#${PANEL_ID} .ezlcsc-part-badge {
			display: inline-flex;
			align-items: center;
			padding: 2px 7px;
			border-radius: 999px;
			background: #eff6ff;
			border: 1px solid #bfdbfe;
			color: var(--ez-blue-dark);
			font-size: 11px;
			font-weight: 700;
			line-height: 1.4;
			font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		}
		#${PANEL_ID} .ezlcsc-part-badge[hidden] {
			display: none !important;
		}
		#${PANEL_ID} .ezlcsc-subtitle {
			margin: 2px 0 0;
			padding: 0;
			color: var(--ez-muted);
			font-size: 12.5px;
			line-height: 1.4;
		}
		#${PANEL_ID} .ezlcsc-toolbar {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 12px;
			flex-wrap: wrap;
			padding: 12px 20px;
			background: #ffffff;
			border-bottom: 1px solid #f1f5f9;
		}
		#${PANEL_ID} .ezlcsc-toolbar[hidden] {
			display: none !important;
		}
		#${PANEL_ID} .ezlcsc-search {
			position: relative;
			display: flex;
			align-items: center;
			flex: 1 1 240px;
			min-width: 180px;
			max-width: 360px;
		}
		#${PANEL_ID} .ezlcsc-search-icon {
			position: absolute;
			left: 11px;
			width: 15px;
			height: 15px;
			color: #94a3b8;
			pointer-events: none;
		}
		#${PANEL_ID} .ezlcsc-search input {
			width: 100%;
			height: 36px;
			margin: 0;
			padding: 0 32px 0 34px;
			border: 1px solid var(--ez-border);
			border-radius: 8px;
			background: var(--ez-soft);
			color: var(--ez-ink);
			font-family: inherit;
			font-size: 13px;
			line-height: normal;
			outline: none;
			box-shadow: none;
			appearance: none;
			-webkit-appearance: none;
			transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
		}
		#${PANEL_ID} .ezlcsc-search input::placeholder {
			color: #94a3b8;
			opacity: 1;
		}
		#${PANEL_ID} .ezlcsc-search input:focus {
			background: #ffffff;
			border-color: #93c5fd;
			box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
		}
		#${PANEL_ID} .ezlcsc-search-clear {
			position: absolute;
			right: 6px;
			display: inline-flex;
			align-items: center;
			justify-content: center;
			width: 24px;
			height: 24px;
			padding: 0;
			border: 0;
			border-radius: 6px;
			background: transparent;
			color: #64748b;
			cursor: pointer;
			appearance: none;
		}
		#${PANEL_ID} .ezlcsc-search-clear:hover {
			background: #e2e8f0;
			color: #334155;
		}
		#${PANEL_ID} .ezlcsc-search-clear[hidden] {
			display: none !important;
		}
		#${PANEL_ID} .ezlcsc-search-clear svg {
			width: 13px;
			height: 13px;
		}
		#${PANEL_ID} .ezlcsc-count {
			color: var(--ez-muted);
			font-size: 12px;
			white-space: nowrap;
		}
		#${PANEL_ID} .ezlcsc-status {
			display: flex;
			align-items: flex-start;
			gap: 8px;
			margin: 12px 20px 0;
			padding: 9px 12px;
			border: 1px solid transparent;
			border-radius: 8px;
			font-size: 12.5px;
			line-height: 1.4;
		}
		#${PANEL_ID} .ezlcsc-status[hidden] {
			display: none !important;
		}
		#${PANEL_ID} .ezlcsc-status-info {
			background: #eff6ff;
			border-color: #bfdbfe;
			color: #1e40af;
		}
		#${PANEL_ID} .ezlcsc-status-success {
			background: #f0fdf4;
			border-color: #bbf7d0;
			color: #166534;
		}
		#${PANEL_ID} .ezlcsc-status-error {
			background: #fef2f2;
			border-color: #fecaca;
			color: #991b1b;
		}
		#${PANEL_ID} .ezlcsc-table-wrap {
			width: 100%;
			overflow-x: auto;
		}
		#${PANEL_ID} table.ezlcsc-table {
			width: 100%;
			margin: 0;
			border-collapse: separate;
			border-spacing: 0;
			background: transparent;
			table-layout: auto;
		}
		#${PANEL_ID} table.ezlcsc-table th,
		#${PANEL_ID} table.ezlcsc-table td {
			margin: 0;
			padding: 10px 20px;
			border: 0;
			background: transparent;
			height: auto;
			vertical-align: middle;
			text-align: left;
			font-family: inherit;
			line-height: 1.4;
		}
		#${PANEL_ID} table.ezlcsc-table th {
			padding-top: 9px;
			padding-bottom: 9px;
			background: #f8fafc;
			border-bottom: 1px solid #e2e8f0;
			color: var(--ez-muted);
			font-size: 11px;
			font-weight: 600;
			letter-spacing: 0.06em;
			text-transform: uppercase;
		}
		#${PANEL_ID} table.ezlcsc-table td {
			border-bottom: 1px solid #f1f5f9;
			color: var(--ez-ink);
			font-size: 13px;
		}
		#${PANEL_ID} table.ezlcsc-table tbody tr:last-child td {
			border-bottom: 0;
		}
		#${PANEL_ID} table.ezlcsc-table tbody tr:hover td {
			background: #f8fafc;
		}
		#${PANEL_ID} table.ezlcsc-table th.ezlcsc-col-actions,
		#${PANEL_ID} table.ezlcsc-table td.ezlcsc-col-actions {
			width: 1%;
			white-space: nowrap;
			text-align: right;
		}
		#${PANEL_ID} .ezlcsc-project-name {
			font-weight: 600;
			color: var(--ez-ink);
			word-break: break-word;
		}
		#${PANEL_ID} .ezlcsc-project-meta {
			max-width: 420px;
			margin-top: 2px;
			color: #94a3b8;
			font-size: 11.5px;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		#${PANEL_ID} .ezlcsc-actions {
			display: inline-flex;
			align-items: center;
			justify-content: flex-end;
			gap: 6px;
		}
		#${PANEL_ID} .ezlcsc-btn {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			gap: 6px;
			min-height: 34px;
			margin: 0;
			padding: 8px 14px;
			border: 1px solid transparent;
			border-radius: 8px;
			background: transparent;
			color: inherit;
			font-family: inherit;
			font-size: 13px;
			font-weight: 600;
			line-height: 1;
			letter-spacing: normal;
			text-transform: none;
			text-decoration: none;
			white-space: nowrap;
			cursor: pointer;
			appearance: none;
			-webkit-appearance: none;
			box-shadow: none;
			transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
		}
		#${PANEL_ID} .ezlcsc-btn svg {
			width: 15px;
			height: 15px;
			display: block;
			flex: 0 0 auto;
		}
		#${PANEL_ID} .ezlcsc-btn:focus-visible {
			outline: 2px solid var(--ez-blue);
			outline-offset: 2px;
		}
		#${PANEL_ID} .ezlcsc-btn:disabled {
			opacity: 0.55;
			cursor: not-allowed;
		}
		#${PANEL_ID} .ezlcsc-btn-primary {
			background: var(--ez-blue);
			border-color: var(--ez-blue);
			color: #ffffff;
			box-shadow: 0 1px 2px rgba(37, 99, 235, 0.25);
		}
		#${PANEL_ID} .ezlcsc-btn-primary:hover:not(:disabled) {
			background: var(--ez-blue-dark);
			border-color: var(--ez-blue-dark);
		}
		#${PANEL_ID} .ezlcsc-btn-soft {
			background: #eff6ff;
			border-color: #bfdbfe;
			color: var(--ez-blue-dark);
		}
		#${PANEL_ID} .ezlcsc-btn-soft:hover:not(:disabled) {
			background: #dbeafe;
		}
		#${PANEL_ID} .ezlcsc-btn-ghost {
			background: #ffffff;
			border-color: var(--ez-border);
			color: #475569;
		}
		#${PANEL_ID} .ezlcsc-btn-ghost:hover:not(:disabled) {
			background: #f8fafc;
			color: var(--ez-ink);
		}
		#${PANEL_ID} .ezlcsc-btn-danger-ghost {
			background: transparent;
			border-color: #fecaca;
			color: #dc2626;
		}
		#${PANEL_ID} .ezlcsc-btn-danger-ghost:hover:not(:disabled) {
			background: #fef2f2;
		}
		#${PANEL_ID} .ezlcsc-btn-sm {
			min-height: 30px;
			padding: 6px 10px;
			border-radius: 7px;
			font-size: 12px;
		}
		#${PANEL_ID} .ezlcsc-btn-icon {
			width: 30px;
			height: 30px;
			min-height: 30px;
			padding: 0;
			border-radius: 7px;
		}
		#${PANEL_ID} .ezlcsc-footer {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 12px;
			flex-wrap: wrap;
			padding: 10px 20px;
			background: #fbfdff;
			border-top: 1px solid #eef2f7;
			color: var(--ez-muted);
			font-size: 12px;
		}
		#${PANEL_ID} .ezlcsc-footer[hidden] {
			display: none !important;
		}
		#${PANEL_ID} .ezlcsc-page-size {
			display: inline-flex;
			align-items: center;
			gap: 8px;
			margin: 0;
			color: var(--ez-muted);
			font-size: 12px;
		}
		#${PANEL_ID} select.ezlcsc-page-size-select,
		#${PANEL_ID} .ezlcsc-page-size select {
			height: 30px;
			margin: 0;
			padding: 0 8px;
			border: 1px solid var(--ez-border);
			border-radius: 7px;
			background: #ffffff;
			color: #334155;
			font-family: inherit;
			font-size: 12px;
			line-height: normal;
			box-shadow: none;
			cursor: pointer;
		}
		#${PANEL_ID} .ezlcsc-pagination {
			display: flex;
			align-items: center;
			gap: 10px;
			flex-wrap: wrap;
		}
		#${PANEL_ID} .ezlcsc-range,
		#${PANEL_ID} .ezlcsc-page-info {
			font-variant-numeric: tabular-nums;
			white-space: nowrap;
		}
		#${PANEL_ID} .ezlcsc-page-info {
			color: #475569;
			font-weight: 600;
		}
		#${PANEL_ID} .ezlcsc-page-buttons {
			display: inline-flex;
			align-items: center;
			gap: 6px;
		}
		#${PANEL_ID} .ezlcsc-state {
			display: flex;
			flex-direction: column;
			align-items: center;
			justify-content: center;
			gap: 8px;
			padding: 28px 20px;
			color: var(--ez-muted);
			font-size: 13px;
			text-align: center;
		}
		#${PANEL_ID} .ezlcsc-state-title {
			color: #334155;
			font-size: 13.5px;
			font-weight: 600;
		}
		#${PANEL_ID} .ezlcsc-state-text {
			max-width: 440px;
			color: var(--ez-muted);
			font-size: 12.5px;
			line-height: 1.45;
		}
		#${PANEL_ID} .ezlcsc-state .ezlcsc-btn {
			margin-top: 4px;
		}
		#${PANEL_ID} .ezlcsc-spinner {
			width: 20px;
			height: 20px;
			border: 2px solid #dbeafe;
			border-top-color: var(--ez-blue);
			border-radius: 50%;
			animation: ezlcsc-spin 0.7s linear infinite;
		}
		@keyframes ezlcsc-spin {
			to {
				transform: rotate(360deg);
			}
		}
		@media (max-width: 640px) {
			#${PANEL_ID} .ezlcsc-header,
			#${PANEL_ID} .ezlcsc-toolbar,
			#${PANEL_ID} .ezlcsc-footer {
				padding-left: 14px;
				padding-right: 14px;
			}
			#${PANEL_ID} .ezlcsc-header > .ezlcsc-btn {
				width: 100%;
			}
			#${PANEL_ID} .ezlcsc-search {
				max-width: none;
				flex-basis: 100%;
			}
			#${PANEL_ID} table.ezlcsc-table th,
			#${PANEL_ID} table.ezlcsc-table td {
				padding-left: 14px;
				padding-right: 14px;
			}
			#${PANEL_ID} .ezlcsc-project-meta {
				max-width: 220px;
			}
		}
	`;

	const QUICK_CSS = `
		#${PANEL_ID} .ezlcsc-project-name-row {
			display: flex;
			align-items: center;
			gap: 8px;
			flex-wrap: wrap;
		}
		#${PANEL_ID} .ezlcsc-active-badge {
			display: inline-flex;
			align-items: center;
			gap: 4px;
			padding: 2px 7px;
			border-radius: 999px;
			background: #dcfce7;
			border: 1px solid #86efac;
			color: #166534;
			font-size: 10.5px;
			font-weight: 700;
			line-height: 1.4;
			white-space: nowrap;
		}
		#${PANEL_ID} table.ezlcsc-table tr.ezlcsc-row-active td {
			background: #f0fdf4;
		}
		#${PANEL_ID} table.ezlcsc-table tr.ezlcsc-row-active:hover td {
			background: #e7fbef;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn {
			display: inline-flex;
			align-items: center;
			gap: 4px;
			height: 24px;
			margin: 0 0 0 8px;
			padding: 0 8px;
			border: 1px solid #bfdbfe;
			border-radius: 6px;
			background: #eff6ff;
			color: #1d4ed8;
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
			font-size: 11.5px;
			font-weight: 700;
			line-height: 1;
			white-space: nowrap;
			vertical-align: middle;
			cursor: pointer;
			box-shadow: 0 1px 2px rgba(37, 99, 235, 0.12);
			appearance: none;
			-webkit-appearance: none;
			transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn:hover:not(:disabled) {
			background: #dbeafe;
			border-color: #93c5fd;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn:focus-visible {
			outline: 2px solid #2563eb;
			outline-offset: 1px;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn:disabled {
			opacity: 0.7;
			cursor: progress;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn.is-success {
			background: #f0fdf4;
			border-color: #86efac;
			color: #166534;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn.is-error {
			background: #fef2f2;
			border-color: #fecaca;
			color: #b91c1c;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn.is-multi {
			background: #f8fafc;
			border-color: #e2e8f0;
			color: #64748b;
			opacity: 0.45;
			cursor: not-allowed;
			box-shadow: none;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn.is-multi:hover:not(:disabled) {
			background: #f8fafc;
			border-color: #e2e8f0;
		}
		#${QUICK_BUTTON_ID}.ezlcsc-quick-import-btn svg {
			width: 12px;
			height: 12px;
			display: block;
			flex: 0 0 auto;
		}
		#${QUICK_TOAST_ID}.ezlcsc-toast {
			position: fixed;
			right: 24px;
			bottom: 24px;
			z-index: 2147483647;
			max-width: 360px;
			padding: 10px 14px;
			border: 1px solid transparent;
			border-radius: 8px;
			background: #0f172a;
			color: #ffffff;
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
			font-size: 13px;
			font-weight: 600;
			line-height: 1.4;
			box-shadow: 0 10px 30px rgba(15, 23, 42, 0.25);
			opacity: 0;
			transform: translateY(8px);
			pointer-events: none;
			transition: opacity 0.18s ease, transform 0.18s ease;
		}
		#${QUICK_TOAST_ID}.ezlcsc-toast-visible {
			opacity: 1;
			transform: translateY(0);
		}
		#${QUICK_TOAST_ID}.ezlcsc-toast-success {
			background: #166534;
			border-color: #15803d;
		}
		#${QUICK_TOAST_ID}.ezlcsc-toast-error {
			background: #b91c1c;
			border-color: #dc2626;
		}
	`;

	/* -------------------------------------------------------------------------- */
	/* Observer / bootstrap                                                       */
	/* -------------------------------------------------------------------------- */

	function startObserver() {
		const root = document.body || document.documentElement;
		if (!root) {
			setTimeout(startObserver, 100);
			return;
		}

		const observer = new MutationObserver(() => {
			scheduleEnsure(200);
		});
		observer.observe(root, { childList: true, subtree: true });

		window.addEventListener('popstate', () => scheduleEnsure(200));
		scheduleEnsure(0);
		if (!activeProjectsPollTimer) {
			activeProjectsPollTimer = setInterval(() => {
				if (isProductPage()) refreshActiveProjectsState();
			}, 3000);
		}
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', startObserver, { once: true });
	} else {
		startObserver();
	}
})();
