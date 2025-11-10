/* TimeMirror - mobile-first day view with localStorage persistence
	 - Events stored per-user or in a temporary bucket until signup
	 - Day timeline is 1440px tall (1px per minute) so events map exactly to minutes
	 - Overlapping events are laid out into columns similar to Google Calendar
*/

const MINUTE_PX = 1; // 1 minute = 1px -> 1440px day height
const LEFT_OFFSET = 60; // px reserved for hour labels (visual)

const TEMP_KEY = 'tm_temp_events';
const USERS_KEY = 'tm_users';
const CURRENT_USER = 'tm_current_user';

let currentDate = new Date();
let timelineEl, eventModal, authModal;
let editingEvent = null; // object {id, date}

function $(id){return document.getElementById(id)}

function formatDate(d){
	return d.toISOString().slice(0,10);
}

function pad(n){return n.toString().padStart(2,'0')}

function minutesFromTimeInput(val){ // 'HH:MM'
	const [h,m] = val.split(':').map(Number);
	return h*60 + m;
}

function timeFromMinutes(mins){
	const h = Math.floor(mins/60);
	const m = mins%60;
	return `${pad(h)}:${pad(m)}`;
}

function readJSON(key, fallback){
	try{return JSON.parse(localStorage.getItem(key)) || fallback}
	catch(e){return fallback}
}

function writeJSON(key, val){localStorage.setItem(key, JSON.stringify(val))}

function getCurrentUserEmail(){return localStorage.getItem(CURRENT_USER)}

function getStorageForUser(email){
	const users = readJSON(USERS_KEY, {});
	return users[email] || null;
}

function saveEventToStore(evt){
	const email = getCurrentUserEmail();
	if(email){
		const users = readJSON(USERS_KEY, {});
		users[email] = users[email] || {password:'', events:[]};
		// replace if id exists
		const idx = users[email].events.findIndex(e=>e.id===evt.id);
		if(idx>=0) users[email].events[idx]=evt; else users[email].events.push(evt);
		writeJSON(USERS_KEY, users);
	} else {
		const arr = readJSON(TEMP_KEY, []);
		const idx = arr.findIndex(e=>e.id===evt.id);
		if(idx>=0) arr[idx]=evt; else arr.push(evt);
		writeJSON(TEMP_KEY, arr);
	}
}

function deleteEventFromStore(id, date){
	const email = getCurrentUserEmail();
	if(email){
		const users = readJSON(USERS_KEY, {});
		const u = users[email]; if(!u) return;
		u.events = u.events.filter(e=>e.id!==id || e.date!==date);
		users[email]=u; writeJSON(USERS_KEY, users);
	} else {
		let arr = readJSON(TEMP_KEY, []);
		arr = arr.filter(e=>e.id!==id || e.date!==date);
		writeJSON(TEMP_KEY, arr);
	}
}

function loadEventsForDate(dateStr){
	// returns array of events for given dateStr
	const email = getCurrentUserEmail();
	let all = [];
	if(email){
		const users = readJSON(USERS_KEY, {});
		const u = users[email]; if(u && u.events) all = u.events.slice();
	} else {
		all = readJSON(TEMP_KEY, []).slice();
	}
	return all.filter(e=>e.date===dateStr).map(e=>Object.assign({},e));
}

function uid(){return Date.now().toString(36)+Math.random().toString(36).slice(2,8)}

/* Helpers for responsive canvas and analytics metrics */
function resizeCanvasForDisplay(canvas, desiredHeight){
	const dpr = window.devicePixelRatio || 1;
	const width = Math.max(240, canvas.clientWidth || canvas.width || 300);
	const height = desiredHeight || Math.round(width * 0.66);
	canvas.width = Math.floor(width * dpr);
	canvas.height = Math.floor(height * dpr);
	canvas.style.height = height + 'px';
	const ctx = canvas.getContext('2d');
	ctx.setTransform(dpr,0,0,dpr,0,0);
	return ctx;
}

function computeMetricsFromEvents(events){
	const res = {totalMinutes:0, productiveMinutes:0, focusWeighted:0, sessionCount:0, avgSessionMin:0, byCategory:{}};
	for(const e of events){
		const s = Number(e.startMin)||0; const en = Number(e.endMin)||0; const dur = Math.max(0, en - s);
		if(dur<=0) continue;
		res.totalMinutes += dur;
		if(['Work','Study','Exercise'].includes(e.category)) res.productiveMinutes += dur;
		res.focusWeighted += (Number(e.rating)||0) * dur;
		res.sessionCount += 1;
		res.byCategory[e.category = (e.category||'Other')] = (res.byCategory[e.category] || 0) + dur;
	}
	res.avgSessionMin = res.sessionCount ? Math.round(res.totalMinutes / res.sessionCount) : 0;
	res.focusScore = res.totalMinutes ? Math.round((res.focusWeighted / res.totalMinutes) * 100)/100 : 0;
	// sort top categories
	res.topCategories = Object.entries(res.byCategory).sort((a,b)=>b[1]-a[1]).slice(0,3).map(x=>({category:x[0], minutes:x[1]}));
	return res;
}

/* Render hour lines & labels */
function renderHours(){
	timelineEl.innerHTML = '';
	for(let h=0; h<24; h++){
		const y = h*60*MINUTE_PX;
		const line = document.createElement('div');
		line.className='hour-line';
		line.style.top = y+'px';
		timelineEl.appendChild(line);
		const label = document.createElement('div');
		label.className='hour-label';
		label.style.top = (y-8)+'px';
		label.style.left = '6px';
		label.textContent = `${h}:00`;
		timelineEl.appendChild(label);
	}
}

/* Layout overlapping events into columns similar to Google Calendar */
function layoutEvents(events){
	// events: array with startMin, endMin
	events.sort((a,b)=>a.startMin - b.startMin || b.endMin - a.endMin);
	const groups = [];
	let currentGroup = null;
	for(const ev of events){
		if(!currentGroup){ currentGroup={events:[ev], maxEnd:ev.endMin}; groups.push(currentGroup); }
		else if(ev.startMin < currentGroup.maxEnd){ currentGroup.events.push(ev); currentGroup.maxEnd = Math.max(currentGroup.maxEnd, ev.endMin); }
		else { currentGroup = {events:[ev], maxEnd:ev.endMin}; groups.push(currentGroup); }
	}

	// assign columns within each group
	const positioned = [];
	for(const g of groups){
		const cols = [];
		for(const ev of g.events){
			let placed=false;
			for(let c=0;c<cols.length;c++){
				const last = cols[c][cols[c].length-1];
				if(ev.startMin >= last.endMin){ cols[c].push(ev); ev.col=c; placed=true; break; }
			}
			if(!placed){ cols.push([ev]); ev.col = cols.length-1; }
			ev.colCount = cols.length;
		}
		// after all assigned, update colCount for each (cols length stable)
		for(const ev of g.events) ev.colCount = cols.length;
		positioned.push(...g.events);
	}
	return positioned;
}

function renderEventsForDate(date){
	const dateStr = formatDate(date);
	const events = loadEventsForDate(dateStr);
	const positioned = layoutEvents(events);
	// available width
	const availWidth = Math.max(120, timelineEl.clientWidth - LEFT_OFFSET - 12);
	// create DOM nodes
	for(const ev of positioned){
		const div = document.createElement('div');
		div.className = 'event cat-'+ev.category.replace(/\s+/g,'');
		div.dataset.id = ev.id;
		div.dataset.date = ev.date;
		const top = ev.startMin * MINUTE_PX;
		const height = Math.max(28, (ev.endMin - ev.startMin)*MINUTE_PX - 2);
		const colIndex = ev.col || 0;
		const colCount = ev.colCount || 1;
		const leftPx = LEFT_OFFSET + Math.floor((availWidth * colIndex) / colCount);
		const widthPx = Math.floor(availWidth / colCount) - 6;
		div.style.top = top + 'px';
		div.style.left = leftPx + 'px';
		div.style.width = widthPx + 'px';
		div.style.height = height + 'px';
		div.innerHTML = `<div class="title">${escapeHtml(ev.title)}</div><div class="meta">${timeFromMinutes(ev.startMin)} – ${timeFromMinutes(ev.endMin)}</div>`;
		div.addEventListener('click', (e)=>{ e.stopPropagation(); openEventModal(ev); });
		timelineEl.appendChild(div);
	}
}

function escapeHtml(s){ return String(s||'').replace(/[&<>\"]/g, c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' })[c]); }

function render(){
	$('currentDate').textContent = currentDate.toDateString();
	renderHours();
	renderEventsForDate(currentDate);
}

/* Modal handling */
function showModal(modal){ modal.setAttribute('aria-hidden','false'); }
function hideModal(modal){ modal.setAttribute('aria-hidden','true'); }

function openEventModal(ev){
	editingEvent = ev ? {id:ev.id, date:ev.date} : null;
	showModal(eventModal);
	$('modalTitle').textContent = ev ? 'Edit Event' : 'New Event';
	$('evtTitle').value = ev ? ev.title : '';
	$('evtCategory').value = ev ? ev.category : 'Work';
	$('evtStart').value = ev ? timeFromMinutes(ev.startMin) : timeFromMinutes(Math.floor((new Date()).getHours()*60));
	$('evtEnd').value = ev ? timeFromMinutes(ev.endMin) : timeFromMinutes((Math.floor((new Date()).getHours()*60) + 30));
	$('evtRating').value = ev ? (ev.rating||3) : 3;
	$('evtNotes').value = ev ? (ev.notes||'') : '';
	$('deleteEvent').style.display = ev ? 'inline-block' : 'none';
}

function openEventModalFromSelection(startMin, endMin){
	editingEvent = null;
	showModal(eventModal);
	$('modalTitle').textContent = 'New Event';
	$('evtTitle').value = '';
	$('evtCategory').value = 'Other';
	$('evtStart').value = timeFromMinutes(startMin);
	$('evtEnd').value = timeFromMinutes(endMin);
	$('evtRating').value = 3;
	$('evtNotes').value = '';
	$('deleteEvent').style.display = 'none';
}

function bindUI(){
	timelineEl = $('timeline');
	eventModal = $('eventModal');
	authModal = $('authModal');

	$('prevDay').addEventListener('click', ()=>{ currentDate.setDate(currentDate.getDate()-1); refreshCurrentView(); });
	$('nextDay').addEventListener('click', ()=>{ currentDate.setDate(currentDate.getDate()+1); refreshCurrentView(); });
	$('authBtn').addEventListener('click', ()=>{ showModal(authModal); });
	$('cancelAuth').addEventListener('click', ()=>hideModal(authModal));
	$('cancelEvent').addEventListener('click', ()=>hideModal(eventModal));

	// auth
	$('signUpBtn').addEventListener('click', ()=>{
		const email = $('authEmail').value.trim(); const pwd = $('authPassword').value;
		if(!email || !pwd) return alert('enter email and password');
		const users = readJSON(USERS_KEY, {});
		if(users[email]) return alert('user exists, please sign in');
		users[email] = {password:pwd, events: readJSON(TEMP_KEY, [])};
		writeJSON(USERS_KEY, users);
		localStorage.removeItem(TEMP_KEY);
		localStorage.setItem(CURRENT_USER, email);
		hideModal(authModal);
		updateAuthButton(); refreshCurrentView();
	});

	$('signInBtn').addEventListener('click', ()=>{
		const email = $('authEmail').value.trim(); const pwd = $('authPassword').value;
		const users = readJSON(USERS_KEY, {});
		if(!users[email] || users[email].password !== pwd) return alert('invalid credentials');
		localStorage.setItem(CURRENT_USER, email);
		hideModal(authModal);
		updateAuthButton(); refreshCurrentView();
	});

	$('downloadCsv').addEventListener('click', ()=>{
		const rows = ['title,category,start,end,rating,notes'];
		const dateStr = formatDate(currentDate);
		const evs = loadEventsForDate(dateStr);
		for(const e of evs){ rows.push(`"${(e.title||'').replace(/"/g,'""')}",${e.category},${timeFromMinutes(e.startMin)},${timeFromMinutes(e.endMin)},${e.rating||''},"${(e.notes||'').replace(/"/g,'""')}"`); }
		const blob = new Blob([rows.join('\n')],{type:'text/csv'});
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a'); a.href=url; a.download = `timemirror_${dateStr}.csv`; a.click(); URL.revokeObjectURL(url);
	});

	// event modal save/delete
	$('eventForm').addEventListener('submit', (e)=>{ e.preventDefault(); saveEventFromModal(); });
	$('deleteEvent').addEventListener('click', ()=>{
		if(!editingEvent) return; if(!confirm('Delete event?')) return;
		deleteEventFromStore(editingEvent.id, editingEvent.date); hideModal(eventModal); refreshCurrentView();
	});

	// timeline selection (pointer events) - supports touch and mouse
	let selecting = false, selStartY=0, selStartMin=0;
	timelineEl.addEventListener('pointerdown', (ev)=>{
		// ignore if clicking on event (that stops propagation)
		selecting = true; selStartY = ev.offsetY; selStartMin = Math.floor(selStartY / MINUTE_PX);
		timelineEl.setPointerCapture(ev.pointerId);
	});
	timelineEl.addEventListener('pointerup', (ev)=>{
		if(!selecting) return; selecting=false; timelineEl.releasePointerCapture(ev.pointerId);
		const endY = ev.offsetY; let a = Math.floor(selStartY / MINUTE_PX); let b = Math.floor(endY / MINUTE_PX); if(a===b) b = a + 30; // minimum 30 minutes
		if(b < a) [a,b] = [b,a]; a = Math.max(0,Math.min(1439,a)); b = Math.max(1,Math.min(1440,b));
		openEventModalFromSelection(a,b);
	});

		// close modals when clicking backdrop
		document.querySelectorAll('.modal').forEach(m=>{ m.addEventListener('click', (e)=>{ if(e.target===m) hideModal(m); });});

		// analytics button -> toggle views
		const analyticsBtn = $('analyticsBtn');
		if(analyticsBtn){ analyticsBtn.addEventListener('click', ()=>{ showView('analytics'); renderAnalytics(); }); }
		const backToDay = $('backToDay'); if(backToDay) backToDay.addEventListener('click', ()=>{ showView('day'); refreshCurrentView(); });

		// save reflection
	const saveRefBtn = $('saveReflection'); if(saveRefBtn) saveRefBtn.addEventListener('click', saveReflection);
	const shareBtn = $('shareAnalytics'); if(shareBtn) shareBtn.addEventListener('click', shareAnalytics);

	updateAuthButton();
	}

function updateAuthButton(){
	const email = getCurrentUserEmail();
	const btn = $('authBtn');
	if(email){ btn.textContent = email; btn.onclick = ()=>{ if(confirm('Sign out?')){ localStorage.removeItem(CURRENT_USER); updateAuthButton(); refreshCurrentView(); } }; }
	else { btn.textContent = 'Sign in'; btn.onclick = ()=>showModal(authModal); }
}

function saveEventFromModal(){
	const title = $('evtTitle').value.trim()||'(No title)';
	const category = $('evtCategory').value;
	const startMin = minutesFromTimeInput($('evtStart').value);
	const endMin = minutesFromTimeInput($('evtEnd').value);
	if(endMin <= startMin) return alert('End must be after start');
	const rating = Number($('evtRating').value)||3; const notes = $('evtNotes').value;
	const dateStr = formatDate(currentDate);
	if(editingEvent){
		const evt = {id:editingEvent.id, date:editingEvent.date, title, category, startMin, endMin, rating, notes};
		saveEventToStore(evt);
	} else {
		const evt = {id: uid(), date: dateStr, title, category, startMin, endMin, rating, notes};
		saveEventToStore(evt);
	}
	hideModal(eventModal); refreshCurrentView();
}

/* --- Analytics / charts / summaries --- */

function loadAllEvents(){
	const email = getCurrentUserEmail();
	if(email){ const users = readJSON(USERS_KEY, {}); return (users[email] && users[email].events) ? users[email].events.slice() : []; }
	return readJSON(TEMP_KEY, []).slice();
}

function showView(v){
	const day = $('dayView'), an = $('analyticsView');
	if(v==='analytics'){ if(day) day.classList.add('hidden'); if(an) an.classList.remove('hidden'); }
	else { if(an) an.classList.add('hidden'); if(day) day.classList.remove('hidden'); }
}

function refreshCurrentView(){
	const an = $('analyticsView');
	if(an && !an.classList.contains('hidden')){ renderAnalytics(); }
	else { render(); }
}

function daysAgoDate(d,ago){ const copy = new Date(d); copy.setDate(copy.getDate()-ago); copy.setHours(0,0,0,0); return copy; }

function renderAnalytics(){
	// compute last 7 days (including currentDate)
	const labels = []; const days = [];
	for(let i=6;i>=0;i--){ const dt = daysAgoDate(currentDate,i); labels.push(dt.toLocaleDateString(undefined,{weekday:'short'})); days.push(formatDate(dt)); }

		const all = loadAllEvents();

		// Day breakdown (selected date)
		const dateStr = formatDate(currentDate);
		const dayEvents = loadEventsForDate(dateStr);
		const dayCatTotals = {};
		for(const de of dayEvents){
			const cat = (de.category||'Other').toString().trim();
			const s = Number(de.startMin)||0; const en = Number(de.endMin)||0; const dur = Math.max(0, en - s);
			dayCatTotals[cat] = (dayCatTotals[cat]||0) + dur;
		}
		// totals per category for week (normalize categories and coerce numbers)
		const catTotals = {};
		const perDayScore = Array(7).fill(0);
		const perDayMinutes = Array(7).fill(0);
		const minutesPerHour = Array(24).fill(0);

		for(const raw of all){
			// coerce and normalize
			const e = Object.assign({}, raw);
			e.startMin = Number(e.startMin);
			e.endMin = Number(e.endMin);
			e.rating = Number(e.rating) || 0;
			e.category = (e.category || 'Other').toString().trim();
			const idx = days.indexOf(e.date);
			const dur = Math.max(0, e.endMin - e.startMin);
			if(idx >= 0){
				catTotals[e.category] = (catTotals[e.category] || 0) + dur;
				perDayScore[idx] += e.rating * dur;
				perDayMinutes[idx] += dur;
			}
			// hour distribution across event minutes (safely loop)
			if(isFinite(e.startMin) && isFinite(e.endMin) && e.endMin > e.startMin){
				const start = Math.max(0, Math.floor(e.startMin));
				const end = Math.min(1440, Math.ceil(e.endMin));
				for(let m = start; m < end; m++){
					const hr = Math.floor(m/60);
					if(hr >= 0 && hr < 24) minutesPerHour[hr] += 1;
				}
			}
		}

	// compute per-day average scores
	const barValues = []; for(let i=0;i<7;i++){ barValues.push(perDayMinutes[i] ? Math.round(perDayScore[i]/perDayMinutes[i]*100)/100 : 0); }

	// summary cards
	const summaryCards = $('summaryCards');
	if(summaryCards){
		summaryCards.innerHTML = '';
		// Day (selected date) stats
		const dateStr = formatDate(currentDate);
		const dayEvents = loadEventsForDate(dateStr);
		let dayTotalMinutes = 0;
		let dayProductive = 0;
		const dayMinutesPerHour = Array(24).fill(0);
		for(const e of dayEvents){
			const s = Number(e.startMin)||0; const en = Number(e.endMin)||0; const dur = Math.max(0, en - s);
			dayTotalMinutes += dur;
			if(e.category === 'Work' || e.category === 'Study' || e.category === 'Exercise') dayProductive += dur;
			for(let m=Math.max(0,Math.floor(s)); m<Math.min(1440,Math.ceil(en)); m++){
				const hr = Math.floor(m/60); if(hr>=0 && hr<24) dayMinutesPerHour[hr] += 1;
			}
		}
		const dayUnproductive = dayTotalMinutes - dayProductive;
		const dayPeak = dayMinutesPerHour.indexOf(Math.max(...dayMinutesPerHour));
		// header
		const dayHeader = document.createElement('div'); dayHeader.style.fontSize='13px'; dayHeader.style.color='var(--muted)'; dayHeader.style.marginBottom='6px'; dayHeader.textContent = `Day — ${new Date(dateStr).toDateString()}`;
		summaryCards.appendChild(dayHeader);
		const dayCards = [
			{title:'Productive (h)', value: (dayProductive/60).toFixed(2)},
			{title:'Unproductive (h)', value: (dayUnproductive/60).toFixed(2)},
			{title:'Total activities', value: dayEvents.length},
			{title:'Peak hour', value: (dayPeak>=0? (dayPeak+':00') : '-')}
		];
		for(const c of dayCards){ const el = document.createElement('div'); el.className='card'; el.style.minWidth='120px'; el.innerHTML = `<div style="font-weight:700">${c.value}</div><div style="font-size:12px;color:var(--muted)">${c.title}</div>`; summaryCards.appendChild(el); }

		// spacer
		summaryCards.appendChild(document.createElement('div'));

		// Week stats (existing)
		const totalWeek = Object.values(catTotals).reduce((a,b)=>a+b,0);
		const productive = (catTotals['Work']||0) + (catTotals['Study']||0) + (catTotals['Exercise']||0);
		const unproductive = totalWeek - productive;
		const mostActiveHour = minutesPerHour.indexOf(Math.max(...minutesPerHour));
		const weekHeader = document.createElement('div'); weekHeader.style.fontSize='13px'; weekHeader.style.color='var(--muted)'; weekHeader.style.margin='8px 0 6px'; weekHeader.textContent = 'Week — last 7 days';
		summaryCards.appendChild(weekHeader);
		const weekCards = [
			{title:'Productive (h)', value: (productive/60).toFixed(1)},
			{title:'Unproductive (h)', value: (unproductive/60).toFixed(1)},
			{title:'Total activities', value: all.filter(a=>days.includes(a.date)).length},
			{title:'Peak hour', value: (mostActiveHour>=0? (mostActiveHour+':00') : '-')}
		];
		for(const c of weekCards){ const el = document.createElement('div'); el.className='card'; el.style.minWidth='120px'; el.innerHTML = `<div style="font-weight:700">${c.value}</div><div style="font-size:12px;color:var(--muted)">${c.title}</div>`; summaryCards.appendChild(el); }
	}

	// draw day pie
	const dayPieCanvas = $('dayPieChart'); const dayPieLegend = $('dayPieLegend'); if(dayPieCanvas){ const dctx = dayPieCanvas.getContext('2d'); drawPie(dctx, dayCatTotals, dayPieLegend); }
	// draw week pie
	const pieCanvas = $('pieChart'); const pieLegend = $('pieLegend'); if(pieCanvas){ const ctx = pieCanvas.getContext('2d'); drawPie(ctx, catTotals, pieLegend); }
	// draw bar
	const barCanvas = $('barChart'); if(barCanvas){ const ctx2 = barCanvas.getContext('2d'); drawBar(ctx2, labels, barValues); }
	// draw heatmap
	const heat = $('heatmap'); if(heat){ const hctx = heat.getContext('2d'); drawHeatmap(hctx, minutesPerHour); }

	// compute professional metrics
	const weekEvents = all.filter(e=>days.includes(e.date));
	// previous week window (7 days before current 7-day window)
	const prevDays = [];
	for(let i=13;i>=7;i--){ const dt = daysAgoDate(currentDate,i); prevDays.push(formatDate(dt)); }
	const prevWeekEvents = all.filter(e=>prevDays.includes(e.date));

	const dayMetrics = computeMetricsFromEvents(dayEvents);
	const weekMetrics = computeMetricsFromEvents(weekEvents);
	const prevWeekMetrics = computeMetricsFromEvents(prevWeekEvents);

	// auto professional summary
	const auto = $('autoSummary'); if(auto){ auto.innerHTML = generateProfessionalSummary(dayMetrics, weekMetrics, prevWeekMetrics); }

	// load any saved reflection for currentDate
	const refArea = $('userReflection'); if(refArea){ const existing = loadReflection(formatDate(currentDate)); refArea.value = existing || ''; }

		// render exact log cube for the selected day
		renderLogCube(currentDate);
}

	function categoryColor(category){
		const colors = {Work:'#3b82f6',Study:'#10b981',Rest:'#f97316',Exercise:'#ef4444',Social:'#7c3aed',Entertainment:'#f43f5e',Sleep:'#06b6d4',Other:'#94a3b8'};
		return colors[category] || '#94a3b8';
	}

	function renderLogCube(date){
		const listEl = $('logList'); if(!listEl) return;
		const dateStr = formatDate(date);
		const events = loadEventsForDate(dateStr).sort((a,b)=>a.startMin - b.startMin);
		listEl.innerHTML = '';
		if(events.length===0){ listEl.innerHTML = '<div style="color:var(--muted);padding:8px">No events for this day</div>'; return; }
		for(const e of events){
			const item = document.createElement('div'); item.className='log-item';
			const sw = document.createElement('div'); sw.className='log-swatch'; sw.style.background = categoryColor(e.category);
			const meta = document.createElement('div'); meta.className='log-meta';
			const title = document.createElement('div'); title.className='log-title'; title.textContent = e.title;
			const time = document.createElement('div'); time.className='log-time'; time.textContent = `${timeFromMinutes(e.startMin)} — ${timeFromMinutes(e.endMin)} · ${((e.endMin - e.startMin)/60).toFixed(2)}h · rating ${e.rating||''}`;
			meta.appendChild(title); meta.appendChild(time);
			item.appendChild(sw); item.appendChild(meta);
			item.addEventListener('click', ()=>{ openEventModal(e); });
			listEl.appendChild(item);
		}
	}

function drawPie(ctx, catTotals, legendEl){
	const canvas = ctx.canvas;
	ctx = resizeCanvasForDisplay(canvas, 180);
	const categories = Object.keys(catTotals);
	const totals = categories.map(c=>catTotals[c]||0);
	const total = totals.reduce((a,b)=>a+b,0);
	ctx.clearRect(0,0,canvas.width,canvas.height);
	if(total===0){ ctx.fillStyle='rgba(255,255,255,0.03)'; ctx.fillRect(0,0,canvas.width,canvas.height); if(legendEl) legendEl.innerHTML='<div style="color:var(--muted)">No data</div>'; return; }
	let start= -Math.PI/2;
	const colors = {Work:'#3b82f6',Study:'#10b981',Rest:'#f97316',Exercise:'#ef4444',Social:'#7c3aed',Entertainment:'#f43f5e',Sleep:'#06b6d4',Other:'#64748b'};
	if(legendEl) legendEl.innerHTML='';
	const cx = canvas.width / (2 * (window.devicePixelRatio||1));
	const cy = canvas.height / (2 * (window.devicePixelRatio||1));
	const radius = Math.min(canvas.width, canvas.height) / (2 * (window.devicePixelRatio||1)) - 8;
	for(const c of categories){ const v = catTotals[c]||0; if(v<=0) continue; const ang = (v/total)*Math.PI*2; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.fillStyle = colors[c] || '#94a3b8'; ctx.arc(cx, cy, radius, start, start+ang); ctx.closePath(); ctx.fill(); start += ang;
		if(legendEl){ const item = document.createElement('div'); item.className='item'; item.innerHTML = `<div class='swatch' style='background:${colors[c]||"#94a3b8"}'></div><div>${c} — ${(v/60).toFixed(2)}h</div>`; legendEl.appendChild(item); }
	}
}

function drawBar(ctx, labels, values){
	const canvas = ctx.canvas;
	ctx = resizeCanvasForDisplay(canvas, 140);
	ctx.clearRect(0,0,canvas.width,canvas.height);
	const w = canvas.width / (window.devicePixelRatio||1); const h = canvas.height / (window.devicePixelRatio||1); const max = Math.max(1, ...values);
	const barW = Math.floor(w / values.length) - 6;
	for(let i=0;i<values.length;i++){
		const x = i*(barW+6) + 8; const val = values[i]; const barH = Math.round((val/max) * (h-24)); ctx.fillStyle = '#06b6d4'; ctx.fillRect(x, h-8-barH, barW, barH);
		ctx.fillStyle = 'var(--muted)'; ctx.font = '11px sans-serif'; ctx.fillText(labels[i], x, h-2);
	}
}

function drawHeatmap(ctx, minutesPerHour){
	const canvas = ctx.canvas;
	ctx = resizeCanvasForDisplay(canvas, 120);
	ctx.clearRect(0,0,canvas.width,canvas.height);
	const w = canvas.width / (window.devicePixelRatio||1); const h = canvas.height / (window.devicePixelRatio||1); const cols = 24; const colW = Math.floor(w/cols);
	const max = Math.max(1, ...minutesPerHour);
	for(let i=0;i<24;i++){
		const intensity = minutesPerHour[i]/max; const y = 8; const x = i*colW; const color = `rgba(6,182,212,${0.12 + intensity*0.88})`; ctx.fillStyle = color; ctx.fillRect(x+2, y, colW-4, h-24);
		ctx.fillStyle = 'var(--muted)'; ctx.font='11px sans-serif'; ctx.fillText(i+':00', x+4, h-6);
	}
}

function generateAutoSummary(catTotals, minutesPerHour){
	const productive = (catTotals['Work']||0) + (catTotals['Study']||0) + (catTotals['Exercise']||0);
	const total = Object.values(catTotals).reduce((a,b)=>a+b,0) || 1;
	const pct = Math.round(productive/total*100);
	const peakHour = minutesPerHour.indexOf(Math.max(...minutesPerHour));
	return `You spent ${(productive/60).toFixed(1)}h on productive activities this week (${pct}%). Peak activity around ${peakHour}:00.`;
}

function generateProfessionalSummary(dayMetrics, weekMetrics, prevWeekMetrics){
	const lines = [];
	// Day summary
	lines.push(`<strong>Today</strong>: You logged ${(dayMetrics.totalMinutes/60).toFixed(2)} h across ${dayMetrics.sessionCount} activities. Productive time: ${(dayMetrics.productiveMinutes/60).toFixed(2)} h (${Math.round((dayMetrics.productiveMinutes/dayMetrics.totalMinutes||0)*100)}%).`);
	lines.push(`Average session: ${Math.round(dayMetrics.avgSessionMin)} min. Focus score: ${dayMetrics.focusScore} / 5.`);
	if(dayMetrics.topCategories && dayMetrics.topCategories.length) lines.push(`Top activity: ${dayMetrics.topCategories[0].category} (${(dayMetrics.topCategories[0].minutes/60).toFixed(2)} h).`);

	// Week summary
	lines.push(`<strong>Week</strong>: Total logged ${(weekMetrics.totalMinutes/60).toFixed(1)} h across ${weekMetrics.sessionCount} activities. Productive ${(weekMetrics.productiveMinutes/60).toFixed(1)} h. Focus score avg: ${weekMetrics.focusScore} / 5.`);
	if(weekMetrics.topCategories && weekMetrics.topCategories.length) {
		const tops = weekMetrics.topCategories.map(t=>`${t.category} ${(t.minutes/60).toFixed(1)}h`).join(', ');
		lines.push(`Top categories: ${tops}.`);
	}

	// Comparison to previous week
	if(prevWeekMetrics.totalMinutes){
		const diff = (weekMetrics.totalMinutes - prevWeekMetrics.totalMinutes)/60;
		const diffStr = diff>=0 ? `+${diff.toFixed(1)}h` : `${diff.toFixed(1)}h`;
		lines.push(`Compared to previous week: ${diffStr} total hours.`);
	}

	// Recommendation
	const productivePct = weekMetrics.totalMinutes ? Math.round(weekMetrics.productiveMinutes / weekMetrics.totalMinutes * 100) : 0;
	if(productivePct < 50) lines.push('<em>Suggestion:</em> Try blocking a focused 90-minute session during your peak productive window to improve deep work time.');
	else lines.push('<em>Tip:</em> Maintain your focus streak; consider short breaks after every 60–90 minutes to sustain energy.');

	return lines.map(l=>`<div style="margin-bottom:6px">${l}</div>`).join('');
}

function saveReflection(){
	const text = $('userReflection').value || '';
	const dateStr = formatDate(currentDate);
	const email = getCurrentUserEmail();
	if(email){ const users = readJSON(USERS_KEY, {}); users[email] = users[email] || {password:'', events:[], reflections:{}}; users[email].reflections = users[email].reflections || {}; users[email].reflections[dateStr] = text; writeJSON(USERS_KEY, users); alert('Reflection saved'); }
	else { const tmp = readJSON(TEMP_KEY+'_ref', {}); tmp[dateStr] = text; writeJSON(TEMP_KEY+'_ref', tmp); alert('Reflection saved locally. Sign up to keep it.'); }
}

function loadReflection(dateStr){ const email = getCurrentUserEmail(); if(email){ const users = readJSON(USERS_KEY, {}); return users[email] && users[email].reflections ? users[email].reflections[dateStr] : ''; } const tmp = readJSON(TEMP_KEY+'_ref', {}); return tmp[dateStr]||''; }

/* Initialize app */
// Sharing functionality
function createShareableAnalytics(dateStr) {
	const events = loadEventsForDate(dateStr);
	const weekStart = daysAgoDate(new Date(dateStr), 6);
	const weekDates = [];
	for(let i = 0; i < 7; i++) {
		const d = new Date(weekStart);
		d.setDate(d.getDate() + i);
		weekDates.push(formatDate(d));
	}
	
	// Collect all week data needed for complete analytics
	const weekEvents = loadAllEvents().filter(e => weekDates.includes(e.date));
	
	// Create complete analytics package
	const analyticsData = {
		date: dateStr,
		dayEvents: events.map(e => ({
			title: e.title,
			category: e.category,
			startMin: e.startMin,
			endMin: e.endMin,
			rating: e.rating || 3
		})),
		weekEvents: weekEvents.map(e => ({
			date: e.date,
			category: e.category,
			startMin: e.startMin,
			endMin: e.endMin,
			rating: e.rating || 3
		}))
	};
	
	// Compress and encode for URL
	return compressToEncodedURIComponent(JSON.stringify(analyticsData));
}

// LZ-based compression for shorter URLs
function compressToEncodedURIComponent(str) {
	const compressed = str
		.replace(/"category":/g, '"c":')
		.replace(/"startMin":/g, '"s":')
		.replace(/"endMin":/g, '"e":')
		.replace(/"rating":/g, '"r":')
		.replace(/"title":/g, '"t":')
		.replace(/"date":/g, '"d":')
		.replace(/"dayEvents":/g, '"de":')
		.replace(/"weekEvents":/g, '"we":');
	return btoa(compressed)
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=/g, '');
}

function decompressFromEncodedURIComponent(encoded) {
	try {
		const base64 = encoded
			.replace(/-/g, '+')
			.replace(/_/g, '/');
		const decompressed = atob(base64)
			.replace(/"c":/g, '"category":')
			.replace(/"s":/g, '"startMin":')
			.replace(/"e":/g, '"endMin":')
			.replace(/"r":/g, '"rating":')
			.replace(/"t":/g, '"title":')
			.replace(/"d":/g, '"date":')
			.replace(/"de":/g, '"dayEvents":')
			.replace(/"we":/g, '"weekEvents":');
		return JSON.parse(decompressed);
	} catch(e) {
		console.error('Invalid share data');
		return null;
	}
}

function shareAnalytics() {
	const dateStr = formatDate(currentDate);
	const shareData = createShareableAnalytics(dateStr);
	const url = new URL(window.location.href);
	url.searchParams.set('view', shareData);
	
	// Use clipboard API to copy the URL
	navigator.clipboard.writeText(url.toString()).then(() => {
		alert('Share link copied to clipboard! The link contains all analytics data and will work on any device.');
	}).catch(() => {
		// Fallback prompt if clipboard API fails
		prompt('Copy this share link:', url.toString());
	});
}

let isSharedView = false;

function checkForSharedData() {
	const params = new URLSearchParams(window.location.search);
	const viewData = params.get('view');
	
	if (viewData) {
		const data = decompressFromEncodedURIComponent(viewData);
		if (data) {
			isSharedView = true;
			currentDate = new Date(data.date);
			
			// Override data loading functions for analytics
			const origLoadEventsForDate = loadEventsForDate;
			const origLoadAllEvents = loadAllEvents;
			
			loadEventsForDate = (dateStr) => {
				if (dateStr === data.date) {
					return data.dayEvents.map(e => ({...e, id: uid(), date: dateStr}));
				}
				return [];
			};
			
			loadAllEvents = () => {
				return [
					...data.dayEvents.map(e => ({...e, id: uid(), date: data.date})),
					...data.weekEvents.map(e => ({...e, id: uid()}))
				];
			};
			
			// Show analytics view
			showView('analytics');
			renderAnalytics();
			
			// Restore original functions
			loadEventsForDate = origLoadEventsForDate;
			loadAllEvents = origLoadAllEvents;
			
			// Hide interactive elements in shared view
			if ($('userReflection')) $('userReflection').style.display = 'none';
			if ($('saveReflection')) $('saveReflection').style.display = 'none';
			if ($('shareAnalytics')) $('shareAnalytics').style.display = 'none';
			if ($('authBtn')) $('authBtn').style.display = 'none';
			if ($('downloadCsv')) $('downloadCsv').style.display = 'none';
			
			// Add shared view indicator
			const header = document.createElement('div');
			header.style.padding = '8px';
			header.style.marginBottom = '12px';
			header.style.background = 'rgba(255,255,255,0.03)';
			header.style.borderRadius = '6px';
			header.style.textAlign = 'center';
			header.style.color = 'var(--muted)';
			header.textContent = '📊 Shared Analytics View';
			$('analyticsView').insertBefore(header, $('analyticsView').firstChild);
		}
	}
}

function init(){
	bindUI();
	checkForSharedData();
	render();
}

// start
window.addEventListener('load', init);

