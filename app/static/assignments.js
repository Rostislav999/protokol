'use strict';

(function assignmentsModule() {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const uid = () => globalThis.crypto?.randomUUID?.() || `assignment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const DEPTS = [
    {id: 'vet', name: 'Ветеринарно-санітарне', short: 'Ветсан'},
    {id: 'bacteriology', name: 'Бактеріологічне', short: 'Бактеріологія'},
    {id: 'chemistry', name: 'Хіміко-токсикологічне', short: 'Хімія та токсикологія'}
  ];
  const state = {
    templates: [], items: [], loaded: false, loading: false, busy: false, source: '', sourceUrl: '',
    text: '', today: '', issueDate: null, nextNumber: null, initialNumber: '', jobId: uid(), result: null, editing: null,
    issuers: [], issuerId: '', warnings: [], numbersChecking:false, numberError:'', deleted:[], audit:null, audit_expected:null
  };
  const clone = value => JSON.parse(JSON.stringify(value));
  let preparingAct = false;
  const changed = () => window.OZWorkspace?.changed('assignments');
  const originText = source => source?.label || ({act:'З акта',manual:'Введено вручну',directory:'Із довідника',template:'Із шаблону',derived:'Обчислено програмою'})[source?.kind] || 'Джерело не збережено';
  const sourceHint = (item,key) => {const text=originText(item.sources?.[key]);return `<small class="field-source" data-assignment-origin="${key}">${text.startsWith('Джерело')?'':'Джерело: '}${esc(text)}</small>`;};
  const itemSelector = item => `[data-assignment-item="${CSS.escape(item.id)}"]`;
  const view = document.createElement('section');
  view.id = 'assignments-view';
  view.hidden = true;
  view.setAttribute('aria-labelledby', 'assignments-title');
  view.innerHTML = `
    <div class="page-heading"><div><p class="eyebrow">ЗРАЗКИ → ВІДДІЛЕННЯ → ЗАВДАННЯ</p><h1 id="assignments-title">Завдання на дослідження</h1><p class="subtitle">Назва зразка та нормативний документ визначають потрібні шаблони для кожного відділення.</p></div><div class="assignment-heading-actions"><button id="assignment-queue" type="button" class="button secondary">Черга актів</button><button id="assignment-upload-more" class="button secondary" hidden>${icon('upload')}Завантажити акти</button><button id="assignment-new" class="button secondary">${icon('plus')}Новий акт</button></div></div>
    <div class="assignment-tabs" role="tablist" aria-label="Розділи завдань"><button id="assignment-tab-work" role="tab" aria-selected="true" class="active">Підготовка завдань</button><button id="assignment-tab-library" role="tab" aria-selected="false">Шаблони завдань <span id="assignment-template-count" class="count-pill">—</span></button></div>
    <div id="assignment-load-error" class="notice warning" hidden><p>Не вдалося завантажити налаштування завдань.</p><button id="assignment-retry" class="text-button">Спробувати знову</button></div>
    <div id="assignment-loading" class="panel empty-state" hidden><div class="spinner small"></div><p>Завантажуємо шаблони та лічильник номерів…</p></div>
    <section id="assignment-work" role="tabpanel" aria-labelledby="assignment-tab-work">
      <div id="assignment-upload-panel" class="panel assignment-upload-panel">
        <div><span class="mini-icon">${icon('file')}</span><h2>Почніть з акта відбору</h2><p>Виберіть один або кілька актів. Кожен файл відкриється в окремому пакеті документів.</p></div>
        <div class="assignment-upload-actions"><button id="assignment-upload" class="button primary">${icon('upload')}Завантажити акти</button><button id="assignment-manual" class="button secondary">Ввести вручну</button></div>
        <input id="assignment-act-file" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.docx,.txt" hidden>
      </div>
      <section id="assignment-processing" class="panel processing" hidden aria-live="polite"><div class="spinner"></div><h2>Читаємо акт відбору</h2><p id="assignment-processing-label">Розпізнаємо назви та нормативні документи…</p><small>Багатосторінковий скан може потребувати кількох хвилин.</small></section>
      <fieldset id="assignment-editor" class="assignment-editor" hidden>
        <legend class="sr-only">Дані для завдань</legend>
        <div id="assignment-source" class="source-banner"></div>
        <div id="assignment-warnings" class="notice warning" hidden></div>
        <div id="assignment-undo" class="notice soft assignment-undo" hidden><span id="assignment-undo-label" role="status"></span><button id="assignment-undo-delete" type="button" class="button secondary">Скасувати видалення</button></div>
        <details class="panel source-details"><summary>Розпізнаний текст акта <span>Переглянути або виправити</span></summary><div class="details-body"><label for="assignment-raw-text">Текст для повторного розбору</label><textarea id="assignment-raw-text" rows="8" spellcheck="false"></textarea><div class="source-actions"><small>Повторний розбір замінить поля та вибір шаблонів.</small><button id="assignment-reparse" type="button" class="button secondary">Повторно розібрати текст</button></div></div></details>
        <section class="panel assignment-number-panel">
          <div class="panel-heading"><div><h2>Номери та дата видачі</h2><p>Один номер зразка використовується в усіх його завданнях.</p></div><span class="subtle-tag">ЛІЧИЛЬНИК ЗБЕРІГАЄТЬСЯ</span></div>
          <div class="form-grid">
            <label class="field"><span id="assignment-start-label">Перший номер зразка *</span><input id="assignment-start-number" type="number" min="1" max="2147483647" step="1" inputmode="numeric" placeholder="Наприклад, 1401"><small id="assignment-number-hint">Вкажіть початковий номер один раз. Після створення завдань програма продовжить нумерацію.</small></label>
            <div class="field">
              <span><label for="assignment-issue-date">Дата видачі завдань *</label></span>
              <input id="assignment-issue-date" type="date" required max="9999-12-31" aria-describedby="assignment-date-hint">
              <small id="assignment-date-hint">Одна дата для всіх зразків і відділень цього акта. <button id="assignment-date-today" type="button" class="text-button">Сьогодні за Києвом</button></small>
            </div>
          </div>
          <div class="assignment-number-footer"><p id="assignment-next-label"></p><button id="assignment-change-next" type="button" class="text-button" hidden>Задати початковий номер</button></div>
          <div class="assignment-number-footer"><p id="assignment-issuer-summary">Особа, яка сформулювала та видала завдання: з обраного шаблону.</p><button id="assignment-open-issuer" type="button" class="button secondary">Хто видає завдання</button></div>
        </section>
        <div class="section-heading"><div><h2>Зразки <span id="assignment-item-count" class="count-pill">0</span></h2><p>Підбір виконується за назвою продукту та НД на відповідність.</p></div><div class="assignment-heading-actions"><button id="assignment-select-unambiguous" type="button" class="button secondary">${icon('check')}Обрати однозначні шаблони</button><button id="assignment-add-before" type="button" class="button secondary">${icon('plus')}Додати на початок</button><button id="assignment-add-item" type="button" class="button secondary">${icon('plus')}Додати в кінець</button></div></div>
        <div id="assignment-items"></div><div class="source-actions"><button id="assignment-add-after-bottom" type="button" class="button secondary">${icon('plus')}Додати зразок у кінець</button></div>
        <div id="assignment-empty" class="panel empty-state" hidden><h3>Зразки ще не визначено</h3><p>Додайте зразок вручну або виправте текст акта.</p></div>
        <div class="notice soft">${icon('info')}<div>Перевірте нормативний документ для кожного продукту. Вага та кількість автоматично підставляються з обраного шаблону кожного відділення. За потреби відредагуйте їх; очищене вручну поле буде позначено «[НЕ ЗАПОВНЕНО]».</div></div>
        <section class="panel generation-panel"><div><label class="confirmation"><input id="assignment-confirmed" type="checkbox"><span>Я перевірив(-ла) зразки, НД, відділення та відповідність кожного шаблону.</span></label><p id="assignment-generation-help" class="generation-help"></p></div><button id="assignment-generate" type="button" class="button primary" disabled>${icon('download')}Створити завдання</button></section>
        <div id="assignment-success" class="notice success" role="status" hidden></div>
      </fieldset>
    </section>
    <section id="assignment-library" role="tabpanel" aria-labelledby="assignment-tab-library" hidden>
      <div class="section-heading"><div><h2>Бібліотека завдань</h2><p>Відділення й НД визначаються з вмісту Word-шаблону.</p></div><button id="assignment-open-upload" class="button primary">${icon('plus')}Додати шаблон</button></div>
      <section class="panel library-panel"><div class="library-toolbar"><label class="search-box">${icon('search')}<input id="assignment-library-search" type="search" placeholder="Назва продукту, НД або синонім" aria-label="Пошук шаблонів завдань"></label><label class="category-filter"><span class="sr-only">Відділення</span><select id="assignment-library-dept"><option value="">Усі відділення</option>${DEPTS.map(d => `<option value="${d.id}">${d.name}</option>`).join('')}</select></label></div><div id="assignment-template-list"></div><div id="assignment-library-empty" class="empty-state" hidden><h3>Шаблонів не знайдено</h3><p>Змініть пошук або додайте Word-шаблон.</p></div></section>
      <div class="notice soft">${icon('info')}<div>Щоб змінити показники, методи випробувань, НД або відділення, відредагуйте сам Word-файл і додайте його як новий шаблон. Назва та синоніми для пошуку редагуються тут.</div></div>
    </section>`;
  $('.main-content').append(view);
  const copyDialog = document.createElement('dialog');
  copyDialog.id = 'assignment-copy-dialog';
  copyDialog.className = 'modal';
  copyDialog.setAttribute('aria-labelledby', 'assignment-copy-title');
  copyDialog.innerHTML = `<form id="assignment-copy-form"><div class="modal-heading"><h2 id="assignment-copy-title">Кілька копій зразка</h2><button type="button" data-copy-close class="icon-button" aria-label="Закрити">${icon('close')}</button></div><div class="modal-body"><p id="assignment-copy-name"></p><label class="field"><span>Кількість нових копій</span><input id="assignment-copy-count" type="number" min="1" max="99" step="1" value="2" required inputmode="numeric"></label><p id="assignment-copy-hint"></p><p class="notice soft">Поля, відділення й шаблони буде скопійовано. Кожна копія матиме окремий номер і потребуватиме перевірки.</p></div><div class="modal-footer"><button type="button" data-copy-close class="button secondary">Скасувати</button><button type="submit" id="assignment-copy-submit" class="button primary">Додати копії</button></div></form>`;
  document.body.append(copyDialog);
  let copyTargetId = null;
  $$('[data-copy-close]',copyDialog).forEach(button => button.addEventListener('click', () => copyDialog.close()));
  copyDialog.addEventListener('close', () => {if (!copyDialog.open) copyTargetId = null;});
  copyDialog.addEventListener('click', event => {if (event.target === copyDialog && !$('#assignment-copy-submit').disabled) copyDialog.close();});
  copyDialog.addEventListener('cancel', event => {if ($('#assignment-copy-submit').disabled) event.preventDefault();});
  $('#assignment-copy-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!event.target.reportValidity()) return;
    const original = state.items.find(item => item.id === copyTargetId);
    if (!original) {copyDialog.close();return;}
    const button = $('#assignment-copy-submit');
    if (button.disabled) return;
    button.disabled = true;
    $$('[data-copy-close]',copyDialog).forEach(control => {control.disabled = true;});
    try {if (await copySample(original, Number($('#assignment-copy-count').value))) copyDialog.close();}
    finally {button.disabled = false;$$('[data-copy-close]',copyDialog).forEach(control => {control.disabled = false;});}
  });
  const dialog = document.createElement('dialog');
  dialog.id = 'assignment-template-dialog';
  dialog.className = 'modal';
  dialog.innerHTML = `<form id="assignment-template-form"><div class="modal-heading"><div><p class="eyebrow">ЗАВДАННЯ</p><h2 id="assignment-dialog-title">Додати шаблон завдання</h2></div><button type="button" id="assignment-dialog-close" class="icon-button" aria-label="Закрити">${icon('close')}</button></div><div class="modal-body"><label id="assignment-template-file-label" class="field"><span>Word-файл *</span><input id="assignment-template-file" type="file" accept=".docx"><small>Формат .docx, до 25 МБ.</small></label><label class="field"><span>Назва шаблону</span><input id="assignment-template-name" maxlength="250" placeholder="Наприклад, Свинина — бактеріологія"></label><label class="field"><span>Синоніми назви продукту</span><textarea id="assignment-template-aliases" rows="3" placeholder="Кожен варіант з нового рядка"></textarea><small>Розділяйте комами або новими рядками.</small></label><label class="field"><span>Область застосування</span><select id="assignment-template-scope"><option value="">Точне найменування</option><option value="first_course">Готові перші страви</option><option value="jam">Джеми</option><option value="ready_second_cereals_potatoes">Другі страви: крупи та картопля</option><option value="ready_second_all">Усі готові другі страви</option></select><small>Розширюйте область лише для шаблону, показники та методи якого придатні для цієї групи продуктів.</small></label><label id="assignment-template-department-label" class="field"><span>Відділення (якщо не визначене в документі)</span><select id="assignment-template-department"><option value="">Автоматично з документа</option>${DEPTS.map(d => `<option value="${d.id}">${d.name}</option>`).join('')}</select></label><div id="assignment-template-metadata" class="notice soft" hidden></div><div class="notice soft compact">Відділення та нормативний документ читаються з Word. Таблиці показників і методів зберігаються з обраного шаблону.</div><p id="assignment-template-error" class="field-error" role="alert" hidden></p></div><div class="modal-footer"><button type="button" id="assignment-dialog-cancel" class="button secondary">Скасувати</button><button type="submit" id="assignment-template-save" class="button primary">Зберегти шаблон</button></div></form>`;
  document.body.append(dialog);
  const issuerDialog = document.createElement('dialog');
  issuerDialog.id = 'assignment-issuer-dialog';
  issuerDialog.className = 'modal';
  issuerDialog.innerHTML = `<form id="assignment-issuer-form"><div class="modal-heading"><div><p class="eyebrow">ОСОБА, ЯКА ВИДАЄ ЗАВДАННЯ</p><h2>Сформулював та видав завдання</h2></div><button type="button" id="assignment-issuer-close" class="icon-button" aria-label="Закрити">${icon('close')}</button></div><div class="modal-body"><label class="field"><span>Збережена особа</span><select id="assignment-issuer-select"><option value="">Залишити особу з Word-шаблону</option></select></label><div class="source-actions"><button type="button" id="assignment-issuer-new" class="text-button">Додати нову особу</button><button type="button" id="assignment-issuer-delete" class="text-button danger" hidden>Видалити особу</button></div><label class="field"><span>Ім’я та прізвище</span><input id="assignment-issuer-name" maxlength="300" placeholder="Наприклад, Олександр ПРІЗВИЩЕ"></label><label class="field"><span>Звання / посада</span><input id="assignment-issuer-position" maxlength="300" placeholder="Наприклад, старший лейтенант"></label><button type="button" id="assignment-issuer-save" class="button secondary">Зберегти дані особи</button><div class="notice soft compact">Обрана особа підставляється в рядок «Сформулював та видав завдання» або «Видав» у завданнях усіх відділень. Вибір зберігається для наступних актів.</div><p id="assignment-issuer-error" class="field-error" role="alert" hidden></p></div><div class="modal-footer"><button type="button" id="assignment-issuer-cancel" class="button secondary">Скасувати</button><button type="submit" id="assignment-issuer-apply" class="button primary">Використовувати</button></div></form>`;
  document.body.append(issuerDialog);

  function notice(message, error = false) {
    const node = document.createElement('div');
    node.className = `toast${error ? ' error' : ''}`;
    const label = document.createElement('span');
    label.textContent = message;
    node.append(label);
    const close = document.createElement('button');
    close.innerHTML = icon('close');
    close.setAttribute('aria-label', 'Закрити повідомлення');
    close.addEventListener('click', () => node.remove());
    node.append(close);
    $('#toast-region').append(node);
    setTimeout(() => node.remove(), error ? 18000 : 7000);
  }
  async function api(url, options = {}) {
    const response = await fetch(url, options);
    if (!response.ok) {
      let message = `Помилка запиту (${response.status}).`;
      try {
        const body = await response.json();
        message = typeof body.detail === 'string' ? body.detail : Array.isArray(body.detail) ? body.detail.map(v => v.msg).join('; ') : body.message || message;
      } catch {}
      throw new Error(message);
    }
    return response;
  }
  const post = (url, body) => api(url, {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body)});
  const deptName = id => DEPTS.find(d => d.id === id)?.name || id;
  const displayDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value.split('-').reverse().join('.') : value || '—';
  const navigate = () => document.dispatchEvent(new CustomEvent('protokol:navigate', {detail: {name: 'assignments'}}));
  function switchTab(library) {
    $('#assignment-library').hidden = !library;
    $('#assignment-work').hidden = library;
    $('#assignment-tab-library').classList.toggle('active', library);
    $('#assignment-tab-work').classList.toggle('active', !library);
    $('#assignment-tab-library').setAttribute('aria-selected', String(library));
    $('#assignment-tab-work').setAttribute('aria-selected', String(!library));
  }
  $('#assignment-tab-work').addEventListener('click', () => switchTab(false));
  $('#assignment-tab-library').addEventListener('click', () => switchTab(true));

  async function load() {
    if (state.loading) return state.loading;
    state.loading = (async () => {
    $('#assignment-loading').hidden = false;
    $('#assignment-load-error').hidden = true;
    try {
      const [templatesResponse, numberResponse, settingsResponse] = await Promise.all([api('/api/assignments/templates'), api('/api/assignments/numbering'), api('/api/settings')]);
      const [data, number, settings] = await Promise.all([templatesResponse.json(), numberResponse.json(), settingsResponse.json()]);
      state.issuers = settings.issuers || [];
      const issuerId = state.issuers.some(issuer => issuer.id === settings.default_issuer_id) ? settings.default_issuer_id : '';
      if (state.loaded && state.issuerId !== issuerId) invalidate();
      state.issuerId = issuerId;
      renderIssuerSummary();
      state.templates = data.templates || [];
      state.items.forEach(item => DEPTS.forEach(department => {
        const selection = item.departments[department.id];
        if (selection.template_id && !state.templates.some(template => template.id === selection.template_id)) {
          selectDepartmentTemplate(item, department.id, '');
        }
        syncDepartmentWeight(item, department.id);
      }));
      state.today = data.today || '';
      state.nextNumber = number.next_number ?? null;
      state.loaded = true;
      $('#assignment-template-count').textContent = state.templates.length;
      $('#nav-assignment-count').textContent = state.templates.length;
      renderLibrary();
      await hydrateNumbers();
      renderNumbering();
      renderItems();
      updateReadiness();
    } catch (error) {
      $('#assignment-load-error p').textContent = error.message;
      $('#assignment-load-error').hidden = false;
    } finally {
      state.loading = false;
      $('#assignment-loading').hidden = true;
    }
    })();
    return state.loading;
  }
  $('#assignment-retry').addEventListener('click', load);
  document.addEventListener('protokol:view', event => {
    if (event.detail.name === 'assignments' && !state.loaded && !state.loading) load();
  });

  function renderIssuerSummary() {
    const issuer = state.issuers.find(value => value.id === state.issuerId);
    $('#assignment-issuer-summary').textContent = issuer
      ? `Сформулював та видав завдання: ${[issuer.position,issuer.name].filter(Boolean).join(' ')}. Джерело: довідник осіб.`
      : 'Особа, яка сформулювала та видала завдання: з обраного Word-шаблону.';
  }
  function renderIssuerOptions(selected = state.issuerId) {
    $('#assignment-issuer-select').innerHTML = '<option value="">Залишити особу з Word-шаблону</option>' +
      state.issuers.map(issuer => `<option value="${esc(issuer.id)}">${esc([issuer.position,issuer.name].filter(Boolean).join(' '))}</option>`).join('');
    $('#assignment-issuer-select').value = selected;
    fillIssuerForm();
  }
  function fillIssuerForm() {
    const issuer = state.issuers.find(value => value.id === $('#assignment-issuer-select').value);
    $('#assignment-issuer-name').value = issuer?.name || '';
    $('#assignment-issuer-position').value = issuer?.position || '';
    $('#assignment-issuer-delete').hidden = !issuer;
    $('#assignment-issuer-error').hidden = true;
  }
  async function refreshIssuers() {
    const settings = await (await api('/api/settings')).json();
    state.issuers = settings.issuers || [];
    return settings;
  }
  function issuerError(error) {
    $('#assignment-issuer-error').textContent = error.message;
    $('#assignment-issuer-error').hidden = false;
  }
  function issuerBusy(value) {
    ['apply','save','delete','new'].forEach(name => { $(`#assignment-issuer-${name}`).disabled = value; });
  }
  async function saveIssuerProfile() {
    const id = $('#assignment-issuer-select').value;
    const values = {name:$('#assignment-issuer-name').value.trim(),position:$('#assignment-issuer-position').value.trim()};
    if (!values.name) throw new Error('Укажіть ім’я та прізвище особи.');
    const response = await api(`/api/settings/issuers${id ? `/${encodeURIComponent(id)}` : ''}`, {
      method:id?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)
    });
    const saved = await response.json();
    await refreshIssuers();
    if (saved.id === state.issuerId) invalidate();
    renderIssuerOptions(saved.id);
    renderIssuerSummary();
    updateReadiness();
    return saved.id;
  }
  $('#assignment-open-issuer').addEventListener('click', async () => {
    if (state.busy) return;
    try {
      await refreshIssuers();
      renderIssuerOptions();
      issuerDialog.showModal();
    } catch (error) { notice(error.message,true); }
  });
  ['#assignment-issuer-close','#assignment-issuer-cancel'].forEach(id => $(id).addEventListener('click', () => issuerDialog.close()));
  issuerDialog.addEventListener('click',event => { if(event.target === issuerDialog) issuerDialog.close(); });
  $('#assignment-issuer-select').addEventListener('change',fillIssuerForm);
  $('#assignment-issuer-new').addEventListener('click', () => {
    $('#assignment-issuer-select').value = '';
    fillIssuerForm();
    $('#assignment-issuer-name').focus();
  });
  $('#assignment-issuer-save').addEventListener('click',async () => {
    issuerBusy(true);
    try { await saveIssuerProfile(); notice('Дані особи збережено. Натисніть «Використовувати», щоб обрати її для завдань.'); }
    catch(error) { issuerError(error); }
    finally { issuerBusy(false); }
  });
  $('#assignment-issuer-delete').addEventListener('click',async () => {
    const id = $('#assignment-issuer-select').value;
    if (!id || !window.confirm('Видалити цю особу з довідника? Уже створені файли збережуть попередні дані.')) return;
    issuerBusy(true);
    try {
      await api(`/api/settings/issuers/${encodeURIComponent(id)}`,{method:'DELETE'});
      await refreshIssuers();
      if (state.issuerId === id) { state.issuerId=''; invalidate(); }
      renderIssuerOptions('');
      renderIssuerSummary();
      updateReadiness();
    } catch(error) { issuerError(error); }
    finally { issuerBusy(false); }
  });
  $('#assignment-issuer-form').addEventListener('submit',async event => {
    event.preventDefault();
    issuerBusy(true);
    try {
      let id = $('#assignment-issuer-select').value;
      const issuer = state.issuers.find(value => value.id === id);
      const name = $('#assignment-issuer-name').value.trim(), position = $('#assignment-issuer-position').value.trim();
      if (id || name || position) {
        if (!issuer || issuer.name !== name || issuer.position !== position) id = await saveIssuerProfile();
      }
      await api('/api/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({default_issuer_id:id})});
      state.issuerId=id;
      invalidate(); renderIssuerSummary(); updateReadiness();
      issuerDialog.close();
      notice(id ? 'Особу для завдань обрано.' : 'У завданнях залишиться особа з відповідного Word-шаблону.');
    } catch(error) { issuerError(error); }
    finally { issuerBusy(false); }
  });

  function blankItem(data = {}) {
    const departments = Object.fromEntries(DEPTS.map(d => [d.id, {enabled:false, enabled_by_user:false, template_id:'', sample_weight:'', weight_edited:false, weight_from_template:false}]));
    return {id: uid(), product_name:'', standard:'', sample_weight:'', assigned_number:null, sample_number:'', skipped:false, allow_number_reuse:false, number_conflict:null, matches:{}, reviewMatches:{}, remembered:{}, matched:false,
      sources:Object.fromEntries(['product_name','standard','sample_weight'].map(key => [key,{kind:'manual',label:'Введено вручну'}])), ...data, departments};
  }
  function savedIndicatorEdits(value) {
    if (!/^[a-f0-9]{64}$/.test(value?.revision || '') || !value.changes || typeof value.changes !== 'object') return null;
    const changes = Object.fromEntries(Object.entries(value.changes).slice(0,1000)
      .filter(([key,text]) => /^\d+$/.test(key) && typeof text === 'string' && text.length <= 15000));
    return Object.keys(changes).length ? {revision:value.revision, changes} : null;
  }
  function defaultDepartmentWeight(item, departmentId) {
    const common = item.departments[departmentId].weight_from_template ? '' : item.sample_weight.trim();
    if (common) return {value:common, source:'common'};
    const template = state.templates.find(value => value.id === item.departments[departmentId].template_id);
    return {value:String(template?.sample_weight || ''), source:template ? 'template' : ''};
  }
  function syncDepartmentWeight(item, departmentId) {
    const selection = item.departments[departmentId];
    if (!selection.weight_edited) {
      const defaults = defaultDepartmentWeight(item, departmentId);
      selection.sample_weight = defaults.value;
      const template = state.templates.find(value => value.id === selection.template_id);
      selection.weight_source = defaults.source === 'common'
        ? {kind:'derived',label:`Зі спільного поля: ${originText(item.sources?.sample_weight)}`}
        : defaults.source === 'template' ? {kind:'template',label:`Із шаблону: ${template?.name || 'обраний шаблон'}`} : null;
    }
  }
  function selectDepartmentTemplate(item, departmentId, templateId) {
    const selection = item.departments[departmentId];
    if (selection.template_id !== templateId) selection.indicator_edits = null;
    selection.template_id = templateId;
    selection.allow_standard_override = false;
    syncDepartmentWeight(item, departmentId);
  }
  function departmentWeightHint(item, departmentId) {
    const selection = item.departments[departmentId];
    if (selection.weight_edited) return selection.sample_weight.trim()
      ? 'Змінено вручну. Це значення буде використано в завданні.'
      : 'Поле очищено вручну. У завданні буде «[НЕ ЗАПОВНЕНО]».';
    const defaults = defaultDepartmentWeight(item, departmentId);
    if (defaults.source === 'common') return `Підставлено зі спільного поля зразка. Джерело: ${originText(item.sources?.sample_weight)}.`;
    if (!defaults.source) return 'Оберіть шаблон, щоб підставити вагу для цього відділення.';
    return defaults.value.trim()
      ? `${originText(selection.weight_source)}. За потреби відредагуйте.`
      : 'У шаблоні вагу не вказано. Заповніть за потреби.';
  }
  function updateDepartmentWeightControl(item, departmentId, card) {
    const selection = item.departments[departmentId];
    const input = $(`[data-dept-weight="${departmentId}"]`,card);
    if (input && input.value !== selection.sample_weight) input.value = selection.sample_weight;
    const hint = $(`[data-dept-weight-hint="${departmentId}"]`,card);
    if (hint) hint.textContent = departmentWeightHint(item, departmentId);
    const reset = $(`[data-dept-weight-reset="${departmentId}"]`,card);
    if (reset) {
      const defaults = defaultDepartmentWeight(item, departmentId);
      reset.hidden = !selection.weight_edited && defaults.source !== 'common';
      reset.disabled = !state.templates.some(template => template.id === selection.template_id);
    }
  }
  function invalidate() {
    state.result = null;
    state.jobId = uid();
    $('#assignment-confirmed').checked = false;
    $('#assignment-success').hidden = true;
    document.dispatchEvent(new CustomEvent('protokol:assignments-invalidated'));
    updateNumberWarnings();
    changed();
  }
  function startingNumber() {
    if (state.nextNumber !== null) return state.nextNumber <= 2147483647 ? Number(state.nextNumber) : null;
    const value = Number(state.initialNumber);
    return Number.isInteger(value) && value >= 1 && value <= 2147483647 ? value : null;
  }
  function activeItems() {
    return state.items.filter(item => !item.skipped);
  }
  function previewNumber(index) {
    const reserved = new Set(state.items.flatMap(item => {
      const value = item.assigned_number || (!item.skipped && item.sample_number);
      return value && Number.isInteger(Number(value)) ? [Number(value)] : [];
    }));
    let candidate = startingNumber();
    for (let i=0;i<=index;i++) {
      const item = state.items[i];
      if (!item) return '—';
      if (item.skipped) {
        if (i === index) return item.assigned_number || '—';
        continue;
      }
      let value = item.assigned_number || item.sample_number;
      if (!value) {
        if (candidate === null) {
          if (i === index) return '—';
          continue;
        }
        while(reserved.has(candidate))candidate++;
        value=candidate++;reserved.add(Number(value));
      }
      if(i===index)return Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=2147483647?String(value):'—';
    }
  }
  let numberRequest=0,numberTimer=null;
  function requestedNumbers(){return Object.fromEntries(activeItems().filter(item=>!item.assigned_number&&item.sample_number&&Number.isInteger(Number(item.sample_number))&&Number(item.sample_number)>=1&&Number(item.sample_number)<=2147483647).map(item=>[item.id,Number(item.sample_number)]));}
  function updateNumberWarnings(){state.items.forEach((item,index)=>{
    const card=$(itemSelector(item));if(!card)return;
    const label=$('[data-number-reuse-label]',card),message=$('[data-number-conflict]',card);
    if(label)label.hidden=item.skipped||!item.number_conflict||!!item.assigned_number;
    if(message)message.textContent=`Номер ${item.number_conflict} раніше використаний. Оберіть інший або підтвердьте повторне використання.`;
    const box=$('[data-number-reuse]',card);if(box)box.checked=!!item.allow_number_reuse;
    const input=$('[data-assignment-number]',card);
    if(input){input.placeholder=previewNumber(index);input.readOnly=!!item.assigned_number;if(item.assigned_number)input.value=item.assigned_number;}
    const preview=$('.assignment-number-preview',card);if(preview)preview.textContent=previewNumber(index);
  });}
  async function hydrateNumbers() {
    const request=++numberRequest;
    if (!state.items.length) {state.numbersChecking=false;state.numberError='';return;}
    const ids = state.items.map(item => item.id);
    const requested=requestedNumbers(),signature=JSON.stringify([ids,requested]);
    state.numbersChecking=true;updateReadiness();
    try {
      const response = await post('/api/assignments/numbering/preview', {sample_ids:ids,requested_numbers:requested});
      const result = await response.json();
      if(request!==numberRequest||signature!==JSON.stringify([state.items.map(item=>item.id),requestedNumbers()]))return;
      if (result.next_number !== undefined) state.nextNumber = result.next_number;
      state.items.forEach(item => {
        if (result.numbers?.[item.id] !== undefined) item.assigned_number = String(result.numbers[item.id]);
        item.number_conflict=result.conflicts?.[item.id]||null;
      });
      state.numberError='';
    } catch (error) {if(request===numberRequest){state.numberError=`Не вдалося перевірити номери зразків: ${error.message}`;notice(state.numberError,true);}}
    finally{if(request===numberRequest){state.numbersChecking=false;updateNumberWarnings();updateReadiness();}}
  }
  // null keeps the automatic Kyiv date. An empty edit must be corrected before export.
  const issueDateInput = $('#assignment-issue-date');
  const issueDate = () => state.issueDate ?? state.today;
  function setIssueDate(value) {
    state.issueDate = value;
    $$('[data-issue-date]').forEach(node => { node.textContent = displayDate(issueDate()); });
    invalidate();
    updateReadiness();
  }
  issueDateInput.addEventListener('input', () => setIssueDate(issueDateInput.validity.valid ? issueDateInput.value : ''));
  $('#assignment-date-today').addEventListener('click', () => {
    issueDateInput.value = state.today;
    setIssueDate(null);
  });

  function renderNumbering() {
    const input = $('#assignment-start-number');
    const existing = state.nextNumber !== null;
    input.readOnly = existing;
    input.value = existing ? state.nextNumber : state.initialNumber;
    $('#assignment-start-label').textContent = existing ? 'Початковий номер для нових зразків' : 'Перший номер зразка *';
    $('#assignment-number-hint').textContent = existing ? 'Кнопкою «Задати початковий номер» можна вказати будь-яке додатне число, зокрема менше. Уже створені зразки збережуть свої номери; ручний вибір може повторити раніше використаний номер.' : 'Вкажіть будь-який додатний початковий номер. Лічильник збережеться лише після успішного створення завдань.';
    issueDateInput.value = issueDate();
    $('#assignment-change-next').hidden = !existing;
    $('#assignment-next-label').textContent = existing ? `У збереженому лічильнику наступний номер: ${state.nextNumber}.` : 'Лічильник ще не налаштовано.';
  }
  $('#assignment-start-number').addEventListener('input', event => {
    state.initialNumber = event.target.value;
    invalidate();
    updateReadiness();
  });
  $('#assignment-change-next').addEventListener('click', async () => {
    if (state.busy) return;
    const value = window.prompt('Початковий номер для нових зразків: будь-яке додатне ціле число, зокрема менше за поточне. Уже створені завдання збережуть свої номери.', state.nextNumber);
    if (value === null) return;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 2147483647) return notice('Вкажіть цілий додатний номер.', true);
    try {
      const response = await post('/api/assignments/numbering', {next_number:number});
      const result = await response.json();
      state.nextNumber = result.next_number;
      invalidate();
      renderNumbering();
      renderItems();
      notice('Початковий номер для нових зразків збережено.');
    } catch (error) { notice(error.message, true); }
  });

  function renderSource() {
    $('#assignment-source').innerHTML = `${icon('file')}<div><strong>${esc(state.source || 'Ручне введення зразків')}</strong><small>Позицій: ${state.items.length} · НД та шаблони потребують перевірки</small></div>${state.sourceUrl ? `<a class="source-original-link" href="${esc(state.sourceUrl)}" target="_blank" rel="noopener noreferrer">Відкрити оригінал акта ${icon('arrow')}</a>` : ''}`;
  }
  function clearSampleHistory() {
    state.deleted = [];
    copyTargetId = null;
    if (copyDialog.open) copyDialog.close();
  }
  async function importData(data, source, issueDate = null) {
    state.issueDate = issueDate;
    clearSampleHistory();
    const manual = !source || source === 'Ручне введення';
    state.items = (data.items || []).map(item => blankItem({id:item.id || uid(), product_name:item.product_name || '', standard:item.standard || '', sample_weight:'',source_location:window.OZActReview.cleanLocation(item.source_location),
      sources:Object.fromEntries(['product_name','standard','sample_weight'].map(key => [key,
        key === 'sample_weight' ? {kind:'manual',label:'Не заповнено'} : data.provenance?.items?.[item.id]?.[key] || {kind:manual?'manual':'act',label:manual?'Введено вручну':`З акта: ${source || 'акт відбору'}`,source:source || ''}]))}));
    state.audit=window.OZActReview.cleanAudit(data.audit);state.audit_expected=window.OZActReview.cleanExpected(data.audit_expected);
    state.text = data.text || '';state.sourceGroup=data.sourceGroup||'';
    state.source = source || 'Акт відбору';
    $('#assignment-raw-text').value = state.text;
    $('#assignment-editor').hidden = false;
    $('#assignment-upload-panel').hidden = true;
    $('#assignment-processing').hidden = true;
    invalidate();
    await hydrateNumbers();
    renderSource();
    const warnings = [...(data.warnings || [])];
    if (state.text && state.items.some(item => !item.standard.trim())) warnings.push('НД на відповідність не прочитано для частини зразків. Вкажіть його за актом перед підбором завдань.');
    state.warnings = warnings;
    $('#assignment-warnings').hidden = warnings.length === 0;
    $('#assignment-warnings').innerHTML = `<strong>Перевірте перед видачею завдань</strong><ul>${warnings.map(v => `<li>${esc(v)}</li>`).join('')}</ul>`;
    renderNumbering();
    renderItems();
    changed();
    for (const item of state.items) {
      if (item.product_name.trim() && item.standard.trim()) await findMatches(item, false);
    }
    renderItems();
  }
  document.addEventListener('protokol:assignments-import', async event => {
    if (state.busy) return notice('Дочекайтеся завершення поточної операції.', true);
    if (state.items.length && !window.confirm('Передати зразки з акта? Поточний список завдань буде замінено.')) return;
    state.busy=true;$('#assignment-editor').disabled=true;updateReadiness();
    try {
      navigate();
      switchTab(false);
      if (!state.loaded) await load();
      if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
      state.sourceUrl = '';
      await importData(event.detail, event.detail.source || 'Зразки з акта');
    } catch(error) {notice(error.message,true);}
    finally {state.busy=false;$('#assignment-editor').disabled=false;updateReadiness();}
  });
  const importResults = document.createElement('dialog');
  importResults.className = 'modal assignment-import-results';
  importResults.setAttribute('aria-labelledby', 'assignment-import-title');
  importResults.innerHTML = `<div class="modal-heading"><h2 id="assignment-import-title">Завантаження актів</h2>
    <button type="button" class="icon-button" data-import-close aria-label="Закрити">×</button></div>
    <div class="modal-body"><p data-import-summary role="status"></p><ul data-import-list></ul><p data-import-error class="field-error" role="alert" hidden></p></div>
    <div class="modal-footer"><button type="button" class="button secondary" data-import-close>Закрити</button></div>`;
  document.body.append(importResults);
  $$('[data-import-close]',importResults).forEach(button => button.addEventListener('click', () => importResults.close()));

  function showImportResults(results) {
    const complete = results.filter(result => !result.error);
    $('[data-import-summary]',importResults).textContent = `Збережено в окремих пакетах: ${complete.length} з ${results.length}.`;
    $('[data-import-error]',importResults).hidden = true;
    const list = $('[data-import-list]',importResults);
    list.replaceChildren(...results.map(result => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = result.error ? `${result.name} — ${result.error}` : result.name;
      row.append(label);
      if (!result.error) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'button secondary';
        open.textContent = 'Відкрити';
        open.addEventListener('click', async () => {
          open.disabled = true;
          try {
            if (window.OZWorkspace.scope !== result.scope) await window.OZWorkspace.activateScope(result.scope);
            navigate(); switchTab(false); importResults.close();
          } catch (error) {
            const message = $('[data-import-error]',importResults);
            message.textContent = error.message;
            message.hidden = false;
          } finally { open.disabled = false; }
        });
        row.append(open);
      }
      return row;
    }));
    importResults.showModal();
  }

  ['#assignment-upload','#assignment-upload-more'].forEach(id => $(id).addEventListener('click', () => $('#assignment-act-file').click()));
  $('#assignment-act-file').addEventListener('change', async event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length || state.busy || preparingAct) return;
    preparingAct = true;
    const results = [];
    switchTab(false);
    updateReadiness();
    try {
      for (const [index, file] of files.entries()) {
        const invalid = !file.size || file.size > 25 * 1024 * 1024 ? 'Файл порожній або перевищує 25 МБ.' :
          !/\.(pdf|jpe?g|png|tiff?|docx|txt)$/i.test(file.name) ? 'Підтримуються PDF, JPG, PNG, TIFF, DOCX і TXT.' : '';
        if (invalid) { results.push({name:file.name, error:invalid}); continue; }
        let scope;
        let recognized = false;
        try {
          scope = await window.OZWorkspace.startNewAct(file.name, {forceNew:files.length > 1});
          state.busy = true;
          $('#assignment-editor').disabled = true;
          $('#assignment-upload-panel').hidden = true;
          $('#assignment-processing').hidden = false;
          $('#assignment-processing-label').textContent = `Файл ${index + 1} з ${files.length} · ${file.name}`;
          const data = await window.OZTasks.run('act',[file],{section:'assignments', batch:{index:index+1, total:files.length}});
          recognized = true;
          if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
          state.sourceUrl = URL.createObjectURL(file);
          await importData(data, file.name);
          await window.OZWorkspace.flushSection('assignments');
          results.push({name:file.name, scope});
        } catch (error) {
          results.push({name:file.name, error:error.message});
          if (!scope || recognized || error.name === 'AbortError') break;
        } finally {
          state.busy = false;
          $('#assignment-editor').disabled = false;
          $('#assignment-processing').hidden = true;
          $('#assignment-upload-panel').hidden = !!state.items.length;
        }
      }
    } finally {
      preparingAct = false;
      updateReadiness();
    }
    if (files.length > 1) {
      files.slice(results.length).forEach(file => results.push({name:file.name, error:'Обробку не розпочато.'}));
      showImportResults(results);
    } else if (results[0]?.error) notice(results[0].error, true);
  });
  $('#assignment-manual').addEventListener('click', async () => {
    if (state.busy || preparingAct) return;
    preparingAct=true;
    try {
      await window.OZWorkspace.startNewAct('Новий акт — ручні завдання');
      state.busy=true;$('#assignment-editor').disabled=true;
      await importData({items:[{}]},'Ручне введення');
    } catch(error) {notice(error.message,true);}
    finally {preparingAct=false;state.busy=false;$('#assignment-editor').disabled=false;updateReadiness();}
  });
  $('#assignment-new').addEventListener('click', async () => {
    if (state.busy || preparingAct) return;
    preparingAct=true;
    try {await window.OZWorkspace.startNewAct();switchTab(false);}
    catch(error) {notice(error.message,true);}
    finally {preparingAct=false;updateReadiness();}
  });
  $('#assignment-raw-text').addEventListener('input',event => { state.text=event.target.value; changed(); });
  $('#assignment-reparse').addEventListener('click', async () => {
    const text = $('#assignment-raw-text').value.trim();
    if (!text) return notice('Вкажіть текст акта.', true);
    const message = state.items.some(item => item.assigned_number) ? 'Повторний розбір створить новий список зразків із новими номерами. Щоб виправити вже зареєстрований зразок зі збереженням номера, змініть поля нижче. Продовжити повторний розбір?' : 'Повторно розібрати текст? Поля зразків і вибір шаблонів буде замінено.';
    if (!window.confirm(message)) return;
    const button = $('#assignment-reparse');
    button.disabled = true;
    try {
      const response = await post('/api/parse', {text});
      await importData({...await response.json(), text,audit:state.audit,audit_expected:state.audit_expected}, state.source, state.issueDate);
    } catch (error) { notice(error.message, true); }
    finally { button.disabled = false; }
  });

  function templateOptions(item, departmentId, query = '') {
    const matches = new Set((item.matches[departmentId] || []).map(t => t.id));
    const reviews = new Set((item.reviewMatches[departmentId] || []).map(t => t.id));
    const selected = item.departments[departmentId].template_id;
    const terms = query.toLocaleLowerCase('uk').trim().split(/\s+/).filter(Boolean);
    const templates = state.templates.filter(t => t.department === departmentId && (t.id === selected ||
      terms.every(term => [t.name,t.product_name,t.standard,t.filename,...(t.aliases || [])].join(' ').toLocaleLowerCase('uk').includes(term))));
    const groups = [
      ['Назва та НД збігаються', templates.filter(t => matches.has(t.id))],
      ['Рекомендації з іншим НД', templates.filter(t => !matches.has(t.id) && reviews.has(t.id))],
      ['Вся база відділення — ручний вибір', templates.filter(t => !matches.has(t.id) && !reviews.has(t.id))]
    ];
    return `<option value="">Оберіть шаблон з усієї бази відділення</option>` + groups.map(([label,entries]) => entries.length
      ? `<optgroup label="${label}">${entries.map(t => `<option value="${esc(t.id)}" data-template-name="${esc(t.name)}" data-template-standard="${esc(t.standard)}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)} · ${esc(t.standard)} · ${esc(t.filename)}</option>`).join('')}</optgroup>` : '').join('');
  }
  function needsManualReview(item, departmentId) {
    const id = item.departments[departmentId].template_id;
    return !!id && !(item.matches[departmentId] || []).some(t => t.id === id);
  }
  function renderDepartment(item, department) {
    const selection = item.departments[department.id];
    const matches = (item.matches[department.id] || []).filter(m => state.templates.some(t => t.id === m.id));
    const selectedTemplate = state.templates.find(t => t.id === selection.template_id);
    const remembered = state.templates.find(t => t.id === item.remembered[department.id] && t.id !== selection.template_id);
    const needsOverride = needsManualReview(item, department.id);
    return `<section class="assignment-department ${selection.enabled ? 'enabled' : ''}" data-department="${department.id}">
      <label class="assignment-dept-toggle" title="Зніміть позначку, щоб пропустити завдання для цього відділення"><input type="checkbox" data-dept-enabled="${department.id}" ${selection.enabled ? 'checked' : ''}><strong>${department.name}</strong></label>
      <div class="assignment-dept-fields" ${selection.enabled ? '' : 'hidden'}><label class="field"><span>Пошук у всій базі відділення</span><input type="search" data-dept-search="${department.id}" placeholder="Назва, НД, синонім або ім’я файла"></label><label class="field"><span>Шаблон завдання *</span><select data-dept-template="${department.id}">${templateOptions(item,department.id)}</select></label>
      ${selectedTemplate ? `<div class="assignment-dept-actions">
        <button class="text-button" type="button" data-assignment-preview="${department.id}">Перегляд завдання</button>
        <button class="text-button" type="button" data-assignment-indicators="${department.id}">${selection.indicator_edits ? 'Показники й методи (змінено)' : 'Показники й методи'}</button>
        <a class="text-button" href="/api/assignments/templates/${encodeURIComponent(selectedTemplate.id)}/download" download>Word-шаблон</a>
      </div>` : ''}
      ${needsOverride ? `<div class="assignment-standard-warning"><strong>Шаблон обрано вручну з усієї бази</strong><br>Зразок: ${esc(item.product_name)}<br>В акті: ${esc(item.standard)}<br>У шаблоні: ${esc(selectedTemplate?.standard || 'не зазначено')}<br>НД буде взято з шаблону. Перевірте показники й методи перед видачею.<label><input type="checkbox" data-dept-override="${department.id}" ${selection.allow_standard_override ? 'checked' : ''}><span>Підтверджую ручний вибір і застосування цього шаблону</span></label></div>` : ''}
      <label class="field"><span>Вага та кількість для відділення</span><input data-dept-weight="${department.id}" value="${esc(selection.sample_weight)}" placeholder="Вага з шаблону або власне значення"><small data-dept-weight-hint="${department.id}">${esc(departmentWeightHint(item, department.id))}</small></label><button type="button" class="text-button" data-dept-weight-reset="${department.id}" ${selection.weight_edited || defaultDepartmentWeight(item, department.id).source === 'common' ? '' : 'hidden'} ${selectedTemplate ? '' : 'disabled'}>Взяти з шаблону</button></div>
      <p class="assignment-dept-hint ${!matches.length ? 'no-match' : ''}">${!selection.enabled && selection.enabled_by_user ? 'Завдання для цього відділення пропущено.' : !item.product_name.trim() || !item.standard.trim() ? 'Для автоматичного підбору вкажіть назву та НД зразка. Шаблон можна обрати вручну з усієї бази.' : !matches.length ? 'Автоматичного збігу немає. Увімкніть відділення та оберіть потрібний шаблон з усієї бази вручну.' : `Відповідних шаблонів: ${matches.length}. Також доступна вся база відділення для ручного вибору.`}</p>
      ${remembered ? `<div class="match-actions"><button type="button" class="match-chip" data-assignment-match="${esc(remembered.id)}" data-match-department="${department.id}"><span>${esc(remembered.name)}</span><small>Останній підтверджений шаблон</small></button></div>` : ''}
      ${selection.enabled && matches.length ? `<div class="match-actions">${matches.slice(0,2).map(m => `<button type="button" class="match-chip" data-assignment-match="${esc(m.id)}" data-match-department="${department.id}" title="${esc(m.reason || 'Перевірте відповідність шаблону')}"><span>${esc(m.name)}</span><small>Схожість ${Math.round(Number(m.score) * 100)}%</small></button>`).join('')}</div>` : ''}
      </section>`;
  }
  function renderItems() {
    state.items.forEach(item => DEPTS.forEach(department => syncDepartmentWeight(item, department.id)));
    $('#assignment-item-count').textContent = state.items.length;
    $('#assignment-empty').hidden = state.items.length > 0;
    $('#assignment-items').innerHTML = state.items.map((item, index) => `<article class="panel item-card assignment-item" data-assignment-item="${esc(item.id)}">
      <div class="item-heading">
        <div class="item-label"><span class="item-number">${index + 1}</span><div><h3 class="item-title">${esc(item.product_name || 'Новий зразок')}</h3><p class="item-subtitle">${item.skipped ? 'Пропущено · ' : ''}Номер зразка: <strong class="assignment-number-preview">${esc(previewNumber(index))}</strong></p></div></div>
        <div class="assignment-item-actions">
          <button type="button" class="text-button assignment-toggle-skip">${item.skipped ? 'Повернути до завдань' : 'Пропустити зразок'}</button>
          <button type="button" class="button secondary assignment-copy" aria-label="Копіювати зразок ${index + 1} наступним" ${item.skipped ? 'hidden' : ''}>Копіювати наступним</button>
          <button type="button" class="text-button assignment-copy-many" aria-label="Додати кілька копій зразка ${index + 1}" ${item.skipped ? 'hidden' : ''}>Кілька копій…</button>
          <button type="button" class="icon-button danger assignment-remove" aria-label="Видалити зразок ${index + 1}">${icon('trash')}</button>
        </div>
      </div>
      <div ${item.skipped ? 'hidden' : ''}>
      <div class="form-grid"><label class="field"><span>Номер зразка</span><input type="number" min="1" max="2147483647" step="1" data-assignment-number value="${esc(item.assigned_number||item.sample_number||'')}" placeholder="${esc(previewNumber(index))}" ${item.assigned_number?'readonly':''}><small>${item.assigned_number?'Уже присвоєний номер зберігається.':'Порожнє поле — автоматична нумерація. Можна вказати номер окремо для цього зразка.'}</small></label></div><label class="confirmation notice warning" data-number-reuse-label ${item.number_conflict&&!item.assigned_number?'':'hidden'}><input type="checkbox" data-number-reuse ${item.allow_number_reuse?'checked':''}><span><span data-number-conflict>Номер ${esc(item.number_conflict)} раніше використаний.</span> Підтверджую повторне використання.</span></label>
      <div class="form-grid"><label class="field wide"><span>Назва зразка *</span><input data-assignment-field="product_name" list="assignment-product-options" value="${esc(item.product_name)}" placeholder="Повне найменування з акта" required>${sourceHint(item,'product_name')}</label><label class="field"><span>НД на відповідність *</span><input data-assignment-field="standard" list="assignment-standard-options" value="${esc(item.standard)}" placeholder="Наприклад, ДСТУ 4450:2005" required>${sourceHint(item,'standard')}</label><label class="field"><span>Спільна вага та кількість (за потреби)</span><input data-assignment-field="sample_weight" value="${esc(item.sample_weight)}" placeholder="Залиште порожнім для ваги з шаблонів"><small>Замінює вагу з шаблонів для відділень без ручних змін.</small>${sourceHint(item,'sample_weight')}</label></div>
      <div class="assignment-match-toolbar"><div class="assignment-match-actions"><button type="button" class="text-button assignment-find">Підібрати за назвою та НД</button>${index ? '<button type="button" class="button secondary assignment-copy-previous">Як у попередньому зразку</button><button type="button" class="button secondary assignment-copy-templates">Лише шаблони з попереднього</button>' : ''}</div><small>Дата видачі: <span data-issue-date>${esc(displayDate(issueDate()))}</span></small></div>
      <div class="assignment-departments">${DEPTS.map(d => renderDepartment(item,d)).join('')}</div>
      </div>
    </article>`).join('');
    renderProductOptions();
    updateNumberWarnings();updateReadiness();
  }
  function renderProductOptions(excludeId = '') {
    for (const [field,id] of [['product_name','assignment-product-options'],['standard','assignment-standard-options']]) {
      let options = $(`#${id}`);
      if (!options) {
        options = document.createElement('datalist');
        options.id = id;
        $('#assignment-items').after(options);
      }
      const values = [...new Set([...state.templates.map(t => t[field]), ...state.items.filter(item => item.id !== excludeId).map(item => item[field])]
        .filter(value => value?.trim()).map(value => value.trim()))].sort((a,b) => a.localeCompare(b,'uk',{numeric:true}));
      options.innerHTML = values.map(value => `<option value="${esc(value)}"></option>`).join('');
    }
  }
  $('#assignment-items').addEventListener('focusin', event => {
    if (event.target.matches('[data-assignment-field="product_name"],[data-assignment-field="standard"]')) {
      renderProductOptions(event.target.closest('[data-assignment-item]').dataset.assignmentItem);
    }
  });
  async function findMatches(item, render = true) {
    if (!item.product_name.trim() || !item.standard.trim()) return notice('Спочатку вкажіть назву та НД зразка.', true);
    const name = item.product_name, standard = item.standard;
    try {
      const response = await post('/api/assignments/match', {product_name:name, standard});
      const data = await response.json();
      if (!state.items.includes(item) || item.product_name !== name || item.standard !== standard) return;
      item.matches = data.departments || {};
      item.reviewMatches = data.review_departments || {};
      item.remembered = data.remembered || {};
      item.matched = true;
      for (const department of DEPTS) {
        const selection = item.departments[department.id];
        const matches = item.matches[department.id] || [];
        const stillAvailable = state.templates.some(template => template.id === selection.template_id && template.department === department.id);
        if (!stillAvailable) selectDepartmentTemplate(item, department.id, '');
        syncDepartmentWeight(item, department.id);
        if (!selection.enabled_by_user) selection.enabled = matches.length > 0 || !!selection.template_id;
        selection.allow_standard_override = false;
      }
      if (render) {
        invalidate();
        renderItems();
        if (data.warnings?.length) notice(data.warnings.join(' '));
      }
    } catch (error) { notice(error.message, true); }
  }
  $('#assignment-items').addEventListener('input', event => {
    const input = event.target;
    const card = input.closest('[data-assignment-item]');
    if (!card) return;
    const item = state.items.find(v => v.id === card.dataset.assignmentItem);
    if (!item) return;
    if(input.matches('[data-assignment-number]')){
      if(item.assigned_number)return;
      item.sample_number=input.value;item.allow_number_reuse=false;item.number_conflict=null;
      invalidate();updateNumberWarnings();updateReadiness();clearTimeout(numberTimer);
      state.numbersChecking=true;updateReadiness();numberTimer=setTimeout(()=>hydrateNumbers(),250);return;
    }
    if (input.dataset.deptSearch) {
      $(`[data-dept-template="${input.dataset.deptSearch}"]`,card).innerHTML = templateOptions(item,input.dataset.deptSearch,input.value);
      return;
    }
    if (input.dataset.assignmentField) {
      const key = input.dataset.assignmentField;
      item[key] = input.value;
      item.sources ||= {};
      item.sources[key] = {kind:'manual',label:'Введено вручну'};
      const originNode = $(`[data-assignment-origin="${key}"]`,card);
      if (originNode) originNode.textContent = 'Джерело: введено вручну';
      if (key === 'product_name' || key === 'standard') {
        item.matches = {}; item.reviewMatches = {}; item.remembered = {}; item.matched = false;
        DEPTS.forEach(d => { item.departments[d.id].allow_standard_override = false; });
        $('.item-title',card).textContent = item.product_name || 'Новий зразок';
        $('.assignment-departments',card).innerHTML = DEPTS.map(d => renderDepartment(item,d)).join('');
      } else if (key === 'sample_weight') {
        DEPTS.forEach(department => {
          syncDepartmentWeight(item, department.id);
          updateDepartmentWeightControl(item, department.id, card);
        });
      }
    } else if (input.dataset.deptWeight) {
      const selection = item.departments[input.dataset.deptWeight];
      selection.sample_weight = input.value;
      selection.weight_edited = true;
      selection.weight_source = {kind:'manual',label:'Введено вручну'};
      updateDepartmentWeightControl(item, input.dataset.deptWeight, card);
    }
    else return;
    invalidate();
    updateReadiness();
  });
  $('#assignment-items').addEventListener('change', event => {
    const input = event.target;
    const card = input.closest('[data-assignment-item]');
    if (!card) return;
    const item = state.items.find(v => v.id === card.dataset.assignmentItem);
    if (!item) return;
    if(input.matches('[data-number-reuse]')){item.allow_number_reuse=input.checked;invalidate();updateReadiness();return;}
    if (input.dataset.deptEnabled) {
      const selection = item.departments[input.dataset.deptEnabled];
      selection.enabled = input.checked;
      selection.enabled_by_user = true;
      invalidate(); renderItems();
    } else if (input.dataset.deptTemplate) {
      selectDepartmentTemplate(item, input.dataset.deptTemplate, input.value);
      invalidate(); renderItems();
    } else if (input.dataset.deptOverride) {
      item.departments[input.dataset.deptOverride].allow_standard_override = input.checked;
      invalidate(); updateReadiness();
    }
  });
  $('#assignment-items').addEventListener('protokol:choose-template',event=>{
    const select=event.target,card=select.closest('[data-assignment-item]');
    const item=state.items.find(value=>value.id===card?.dataset.assignmentItem),department=select.dataset.deptTemplate;
    if(!item)return;
    window.OZTemplatePicker.open({family:'assignments',title:`Шаблони: ${deptName(department)}`,subtitle:item.product_name||'Ручний вибір із бази відділення',
      templates:state.templates.filter(t=>t.department===department).map(t=>({...t,group:deptName(t.department)})),
      selectedId:item.departments[department].template_id,recommendedIds:(item.matches[department]||[]).map(t=>t.id),
      downloadUrl:t=>`/api/assignments/templates/${encodeURIComponent(t.id)}/download`,
      focusSelector:`${itemSelector(item)} [data-dept-template="${department}"]`,
      onSelect:id=>{select.value=id;select.dispatchEvent(new Event('change',{bubbles:true}));}
    });
  });
  $('#assignment-items').addEventListener('click', async event => {
    const card = event.target.closest('[data-assignment-item]');
    if (!card) return;
    const item = state.items.find(v => v.id === card.dataset.assignmentItem);
    if (!item) return;
    if (event.target.closest('.assignment-toggle-skip')) {
      if (state.busy || state.numbersChecking) return;
      item.skipped = !item.skipped;
      invalidate();
      renderItems();
      await hydrateNumbers();
      renderNumbering();
      $(`${itemSelector(item)} .assignment-toggle-skip`)?.focus({preventScroll:true});
      return;
    }
    if (event.target.closest('.assignment-copy-previous')) {
      const index = state.items.indexOf(item);
      if (index < 1 || state.busy) return;
      const {product_name, standard, sample_weight, departments, matches, reviewMatches, remembered, matched} = clone(state.items[index - 1]);
      const sources = Object.fromEntries(['product_name', 'standard', 'sample_weight'].map(key =>
        [key, {kind:'manual', label:`Скопійовано зі зразка ${index}`}]));
      const updated = {...item, product_name, standard, sample_weight, departments, matches, reviewMatches, remembered, matched, sources};
      state.items[index] = updated;
      invalidate();
      renderItems();
      $(`${itemSelector(updated)} .assignment-copy-previous`).focus({preventScroll:true});
      notice(`Дані зразка ${index} скопійовано до зразка ${index + 1}.`);
      return;
    }
    if (event.target.closest('.assignment-copy-templates')) {
      const previous = state.items[state.items.indexOf(item) - 1];
      if (!previous || state.busy) return;
      let copied = 0;
      for (const department of DEPTS) {
        const id = department.id;
        const {enabled, template_id} = previous.departments[id];
        if (!enabled || !state.templates.some(template => template.id === template_id && template.department === id)) continue;
        selectDepartmentTemplate(item, id, template_id);
        item.departments[id].enabled = true;
        item.departments[id].enabled_by_user = true;
        copied++;
      }
      if (!copied) return notice('Оберіть шаблони у попередньому зразку.', true);
      invalidate();
      renderItems();
      $(`${itemSelector(item)} .assignment-copy-templates`).focus({preventScroll:true});
      notice(`Скопійовано шаблони для відділень ${copied}.`);
      return;
    }
    const tools = event.target.closest('[data-assignment-preview], [data-assignment-indicators]');
    if (tools) {
      if (state.busy || item.skipped) return;
      const department = tools.dataset.assignmentPreview || tools.dataset.assignmentIndicators;
      const selection = item.departments[department];
      const template = state.templates.find(value => value.id === selection?.template_id);
      if (!template) return notice('Оберіть шаблон завдання.', true);
      const label = `${item.product_name || 'Зразок'} · ${deptName(department)}`;
      if (tools.dataset.assignmentPreview) {
        if (!issueDate()) return issueDateInput.reportValidity();
        const number = Number(previewNumber(state.items.indexOf(item)));
        window.OZAssignmentTools.preview(label, {department, issuer_id:state.issuerId, issue_date:state.issueDate,
          item:assignmentPayload(item, [department], Number.isInteger(number) ? number : null)}, tools);
      } else {
        window.OZTemplateEditor.open({url:`/api/assignments/templates/${encodeURIComponent(template.id)}/indicators`,
          name:label, draft:true, edits:selection.indicator_edits, onSaved:edits => {
            if (!state.items.includes(item) || selection.template_id !== template.id) throw new Error('Вибір шаблону змінився.');
            selection.indicator_edits = Object.keys(edits.changes).length ? edits : null;
            invalidate(); renderItems();
          }});
      }
      return;
    }
    if (event.target.closest('.assignment-copy')) {
      await copySample(item);
      return;
    }
    if (event.target.closest('.assignment-copy-many')) {
      if (state.busy || state.numbersChecking || state.items.length >= 100) return;
      copyTargetId = item.id;
      const available = 100 - state.items.length;
      $('#assignment-copy-name').textContent = item.product_name || 'Новий зразок';
      $('#assignment-copy-count').max = String(available);
      $('#assignment-copy-count').value = Math.min(2,available);
      $('#assignment-copy-hint').textContent = `Можна додати до ${available} копій. Копії з’являться одразу після цього зразка.`;
      copyDialog.showModal();
      $('#assignment-copy-count').focus();
      $('#assignment-copy-count').select();
      return;
    }
    const weightReset = event.target.closest('[data-dept-weight-reset]');
    if (weightReset) {
      const departmentId = weightReset.dataset.deptWeightReset;
      item.departments[departmentId].weight_edited = false;
      item.departments[departmentId].weight_from_template = true;
      syncDepartmentWeight(item, departmentId);
      updateDepartmentWeightControl(item, departmentId, card);
      invalidate(); updateReadiness();
      return;
    }
    if (event.target.closest('.assignment-remove')) {
      if (state.busy || state.numbersChecking) return;
      freezeNumbers();
      const index = state.items.indexOf(item);
      state.deleted.push({item:clone(item),index,before:state.items[index - 1]?.id,after:state.items[index + 1]?.id});
      if (state.deleted.length > 10) state.deleted.shift();
      state.items = state.items.filter(v => v !== item);
      invalidate(); renderItems(); renderSource();
    }
    if (event.target.closest('.assignment-find')) {
      const button = event.target.closest('.assignment-find');
      button.disabled = true;
      button.textContent = 'Шукаємо…';
      await findMatches(item);
      button.disabled = false;
      button.textContent = 'Підібрати за назвою та НД';
    }
    const match = event.target.closest('[data-assignment-match]');
    if (match) {
      const id = match.dataset.matchDepartment;
      selectDepartmentTemplate(item, id, match.dataset.assignmentMatch);
      item.departments[id].enabled = true;
      item.departments[id].enabled_by_user = true;
      invalidate(); renderItems();
    }
  });
  function freezeNumbers() {
    const numbers = state.items.map((_,index) => Number(previewNumber(index)));
    state.items.forEach((item,index) => {
      if (!item.assigned_number && Number.isInteger(numbers[index])) item.sample_number = String(numbers[index]);
    });
  }
  $('#assignment-undo-delete').addEventListener('click', async () => {
    if (state.busy || state.numbersChecking || !state.deleted.length) return;
    if (state.items.length >= 100) return notice('Для відновлення звільніть місце: у списку може бути до 100 зразків.',true);
    freezeNumbers();
    const {item,index,before,after} = state.deleted.pop();
    DEPTS.forEach(department => {item.departments[department.id].allow_standard_override = false;});
    item.allow_number_reuse = false;
    const afterIndex = state.items.findIndex(value => value.id === after);
    const beforeIndex = state.items.findIndex(value => value.id === before);
    const position = afterIndex >= 0 ? afterIndex : beforeIndex >= 0 ? beforeIndex + 1 : Math.min(index,state.items.length);
    state.items.splice(position,0,item);
    invalidate(); await hydrateNumbers(); renderNumbering(); renderItems(); renderSource();
    $(itemSelector(item))?.scrollIntoView({behavior:'smooth',block:'center'});
    const number = item.assigned_number || item.sample_number;
    if (number && state.items.some(other => other !== item && String(other.assigned_number || other.sample_number) === String(number))) {
      notice(`Зразок відновлено. Номер ${number} уже є в списку — змініть повторний номер перед створенням завдань.`,true);
    }
  });
  async function copySample(original, count = 1) {
    if (state.busy || state.numbersChecking) return false;
    if (!Number.isInteger(count) || count < 1 || state.items.length + count > 100) {
      notice('Укажіть кількість копій так, щоб у списку було не більше 100 зразків.', true);
      return false;
    }
    const previews = state.items.map((_,index) => Number(previewNumber(index)));
    const numbers = previews.filter(Number.isInteger);
    const next = numbers.length ? Math.max(...numbers, (startingNumber() || 1) - 1) + 1 : null;
    if (next !== null && next + count - 1 > 2147483647) {
      notice('Для всіх копій потрібні вільні номери у дозволеному діапазоні.', true);
      return false;
    }
    // Freeze existing automatic previews before inserting a new sample in the
    // middle. Issued numbers and other samples must not change.
    freezeNumbers();
    const copies = Array.from({length:count},(_,index) => {
      const item = {...clone(original), id:uid(), assigned_number:null, sample_number:next === null ? '' : String(next + index),
        skipped:false, allow_number_reuse:false, number_conflict:null};
      DEPTS.forEach(department => {item.departments[department.id].allow_standard_override = false;});
      return item;
    });
    state.items.splice(state.items.indexOf(original) + 1, 0, ...copies);
    invalidate(); await hydrateNumbers(); renderNumbering(); renderItems(); renderSource();
    const card = $(itemSelector(copies[0]));
    if (card) {
      card.scrollIntoView({behavior:'smooth', block:'center'});
      $('[data-assignment-field="product_name"]',card).focus({preventScroll:true});
    }
    return true;
  }
  async function addSample(where) {
    if(state.busy||state.numbersChecking)return;
    if(state.items.length>=100)return notice('В одному списку може бути до 100 зразків.',true);
    const previews=state.items.map((_,index)=>Number(previewNumber(index)));
    const numbers=previews.filter(Number.isInteger);
    const value=numbers.length?(where==='before'?Math.min(...numbers)-1:Math.max(...numbers)+1):null;
    if(value!==null&&(value<1||value>2147483647))return notice('Для зразка потрібен додатний номер у дозволеному діапазоні.',true);
    state.items.forEach((item,index)=>{const number=previews[index];if(!item.assigned_number&&Number.isInteger(number)&&number>=1)item.sample_number=String(number);});
    const item=blankItem({sample_number:value===null?'':String(value)});
    if(where==='before')state.items.unshift(item);else state.items.push(item);
    invalidate(); await hydrateNumbers(); renderNumbering(); renderItems(); renderSource();
    const card = $(itemSelector(item));
    card.scrollIntoView({behavior:'smooth',block:'center'});
    $('input[data-assignment-field="product_name"]',card).focus({preventScroll:true});
  }
  $('#assignment-add-item').addEventListener('click',()=>addSample('after'));
  $('#assignment-add-before').addEventListener('click',()=>addSample('before'));
  $('#assignment-add-after-bottom').addEventListener('click',()=>addSample('after'));
  $('#assignment-select-unambiguous').addEventListener('click', () => {
    if (state.busy || !state.loaded || !state.items.length) return;
    invalidate();
    let selected = 0;
    activeItems().forEach(item => DEPTS.forEach(department => {
      const choice = item.departments[department.id];
      if (!choice.enabled || choice.template_id) return;
      const candidates = (item.matches[department.id] || []).filter(match => state.templates.some(template => template.id === match.id && template.department === department.id));
      if (candidates.length !== 1 || !Number.isFinite(Number(candidates[0].score)) || Number(candidates[0].score) < 0.5) return;
      selectDepartmentTemplate(item, department.id, candidates[0].id);
      selected++;
    }));
    renderItems();
    const unresolved = activeItems().reduce((count,item) => count + DEPTS.filter(department => item.departments[department.id].enabled && !item.departments[department.id].template_id).length, 0);
    notice(`Обрано однозначних шаблонів: ${selected}. ${unresolved ? `Ще ${unresolved} потребують ручного вибору.` : 'Перевірте дані та підтвердьте їх перед створенням завдань.'}`);
  });

  function missing() {
    const issues = [];
    const active = activeItems();
    if (!state.loaded) issues.push('завантаження налаштувань');
    if (!active.length) issues.push('принаймні один зразок для видачі');
    if (!issueDate()) issues.push('коректна дата видачі завдань');
    if (active.some(item => !item.assigned_number&&!item.sample_number) && startingNumber() === null) issues.push('початковий номер зразка');
    if(state.numbersChecking)issues.push('перевірка номерів');
    if(state.numberError)issues.push(state.numberError);
    const seenNumbers=new Set();
    let count = 0;
    state.items.forEach((item,index) => {
      if (item.skipped) return;
      const number=previewNumber(index);
      if(number==='—')issues.push(`зразок ${index+1}: коректний номер`);
      if(seenNumbers.has(number))issues.push(`повторний номер ${number}`);seenNumbers.add(number);
      if(item.number_conflict&&!item.allow_number_reuse&&!item.assigned_number)issues.push(`зразок ${index+1}: підтвердження повторного номера`);
      if (!item.product_name.trim()) issues.push(`зразок ${index + 1}: назва`);
      if (!item.standard.trim()) issues.push(`зразок ${index + 1}: НД`);
      const selected = DEPTS.filter(d => item.departments[d.id].enabled);
      if (!selected.length) issues.push(`зразок ${index + 1}: відділення`);
      selected.forEach(d => {
        const id = item.departments[d.id].template_id;
        if (!id || !state.templates.some(t => t.id === id && t.department === d.id)) issues.push(`зразок ${index + 1}: шаблон (${d.short})`);
        if (needsManualReview(item,d.id) && !item.departments[d.id].allow_standard_override) issues.push(`зразок ${index + 1}: підтвердження ручного вибору (${d.short})`);
        count++;
      });
    });
    issues.push(...(window.OZActReview?.issues('assignments')||[]).filter(issue=>issue.level==='error').map(issue=>issue.message));
    return {issues,count,sampleCount:active.length};
  }
  function updateReadiness() {
    window.OZActReview?.update('assignments');
    const {issues,count,sampleCount} = missing();
    const confirmed = $('#assignment-confirmed').checked;
    const ready = !issues.length && confirmed && !state.busy;
    $('#assignment-generate').disabled = !ready;
    $('#assignment-new').disabled = state.busy || preparingAct;
    $('#assignment-queue').disabled = state.busy || preparingAct;
    $('#assignment-upload-more').hidden = !state.items.length;
    ['#assignment-upload','#assignment-upload-more','#assignment-manual'].forEach(id => {$(id).disabled=state.busy || preparingAct;});
    $('#assignment-select-unambiguous').disabled = state.busy || !state.loaded || !sampleCount;
    ['#assignment-add-item','#assignment-add-before','#assignment-add-after-bottom'].forEach(id=>{$(id).disabled=state.busy||state.numbersChecking||state.items.length>=100;});
    $$('.assignment-copy,.assignment-copy-many').forEach(button => {button.disabled=state.busy||state.numbersChecking||state.items.length>=100;});
    $$('.assignment-copy-previous,.assignment-copy-templates').forEach(button => {button.disabled=state.busy;});
    $$('.assignment-remove').forEach(button => {button.disabled=state.busy||state.numbersChecking;});
    $$('.assignment-toggle-skip').forEach(button => {button.disabled=state.busy||state.numbersChecking;});
    $('#assignment-undo').hidden = !state.deleted.length;
    const deleted = state.deleted.at(-1)?.item;
    $('#assignment-undo-label').textContent = deleted ? `Видалено: ${deleted.product_name || 'Новий зразок'}. Доступно для відновлення: ${state.deleted.length}.` : '';
    $('#assignment-undo-delete').disabled = state.busy || state.numbersChecking || state.items.length >= 100;
    $('#assignment-generation-help').classList.toggle('ready',ready);
    $('#assignment-generation-help').textContent = issues.length ? `Потрібно: ${issues.slice(0,3).join('; ')}${issues.length > 3 ? `; ще ${issues.length - 3}` : ''}.` : !confirmed ? 'Підтвердьте перевірку даних і шаблонів.' : state.result ? 'Архів можна завантажити повторно з тими самими номерами.' : `Буде створено ${count} завдань для ${sampleCount} зразків.`;
    $('#assignment-generate').innerHTML = state.busy ? 'Створюємо завдання…' : `${icon('download')}${state.result ? 'Завантажити повторно' : 'Створити завдання'}`;
  }
  function reviewIssues() {
    const issues = [];
    const active = activeItems();
    const add = (message,selector,level = 'error') => issues.push({message,selector,level,section:'assignments'});
    if (!state.loaded) add('Не завантажено шаблони та налаштування завдань.','#assignment-retry');
    if (!state.items.length) add('Додайте принаймні один зразок.','#assignment-manual');
    else if (!active.length) add('Поверніть принаймні один зразок до завдань.','.assignment-toggle-skip');
    if (active.some(item => !item.assigned_number&&!item.sample_number) && startingNumber() === null) add('Укажіть початковий номер нового зразка.','#assignment-start-number');
    if (active.length && !issueDate()) add('Укажіть дату видачі завдань.','#assignment-issue-date');
    if(state.numbersChecking)add('Триває перевірка номерів зразків.','#assignment-start-number');
    if(state.numberError)add(state.numberError,'#assignment-start-number');
    const seenNumbers=new Set();
    state.items.forEach((item,index) => {
      if (item.skipped) return;
      const base = itemSelector(item);
      const field = key => `${base} [data-assignment-field="${key}"]`;
      const number=previewNumber(index);
      if(number==='—')add(`Зразок ${index+1}: укажіть коректний номер.`,`${base} [data-assignment-number]`);
      if(seenNumbers.has(number))add(`Номер ${number} повторюється у списку.`,`${base} [data-assignment-number]`);seenNumbers.add(number);
      if(item.number_conflict&&!item.allow_number_reuse&&!item.assigned_number)add(`Номер ${number} раніше використаний. Підтвердьте повторне використання або змініть номер.`,`${base} [data-number-reuse]`);
      if (!item.product_name.trim()) add(`Зразок ${index+1}: не заповнено назву.`,field('product_name'));
      if (!item.standard.trim()) add(`Зразок ${index+1}: не заповнено НД на відповідність.`,field('standard'));
      const selected = DEPTS.filter(department => item.departments[department.id].enabled);
      if (!selected.length) add(`Зразок ${index+1}: оберіть відділення.`,`${base} [data-dept-enabled="vet"]`);
      selected.forEach(department => {
        const selection = item.departments[department.id];
        const selector = `${base} [data-dept-template="${department.id}"]`;
        if (!selection.template_id || !state.templates.some(template => template.id === selection.template_id && template.department === department.id)) add(`Зразок ${index+1}: оберіть наявний шаблон (${department.short}).`,selector);
        if (needsManualReview(item,department.id) && !selection.allow_standard_override) add(`Зразок ${index+1}: підтвердьте ручний вибір шаблону (${department.short}).`,`${base} [data-dept-override="${department.id}"]`);
        if (!selection.sample_weight.trim()) add(`Зразок ${index+1}: не заповнено вагу й кількість (${department.short}); буде позначка «[НЕ ЗАПОВНЕНО]».`,`${base} [data-dept-weight="${department.id}"]`,'warning');
      });
    });
    state.warnings.forEach(message => add(message,'#assignment-warnings','warning'));
    issues.push(...(window.OZActReview?.issues('assignments')||[]));
    return issues;
  }
  $('#assignment-confirmed').addEventListener('change', updateReadiness);
  function revealIssue(issue) {
    navigate(); switchTab(false);
    requestAnimationFrame(() => {
      const field = issue?.selector ? $(issue.selector) : null;
      const node = window.OZTemplatePicker?.control(field) || field;
      const details = node?.closest('details');
      if (details) details.open = true;
      node?.scrollIntoView({block:'center',behavior:'smooth'});
      node?.focus({preventScroll:true});
    });
  }
  $('#assignment-queue').addEventListener('click', () => window.OZAssignmentTools.queue(async scope => {
    if (scope !== window.OZWorkspace.scope) await window.OZWorkspace.activateScope(scope);
    revealIssue(reviewIssues().find(issue => issue.level === 'error'));
  }));
  function assignmentPayload(item, departments = DEPTS.filter(d => item.departments[d.id].enabled).map(d => d.id),
                             number = !item.assigned_number && item.sample_number ? Number(item.sample_number) : null) {
    return {id:item.id, product_name:item.product_name.trim(), standard:item.standard.trim(), sample_weight:item.sample_weight.trim(),
      ...(number === null ? {} : {sample_number:number, allow_number_reuse:!!item.allow_number_reuse}),
      departments:Object.fromEntries(departments.map(id => {
        const selection = item.departments[id];
        return [id,{template_id:selection.template_id,sample_weight:selection.sample_weight.trim(),
          allow_standard_override:!!selection.allow_standard_override,
          ...(selection.indicator_edits ? {indicator_edits:selection.indicator_edits} : {})}];
      }))};
  }
  $('#assignment-generate').addEventListener('click', async () => {
    if (missing().issues.length || !$('#assignment-confirmed').checked || state.busy) return;
    const items = activeItems();
    const base = startingNumber();
    const payload = state.result?.payload || {
      job_id:state.jobId, confirmed:true, start_number:base, issuer_id:state.issuerId, issue_date:state.issueDate,
      items:items.map(item => assignmentPayload(item))
    };
    state.busy = true;
    $('#assignment-editor').disabled = true;
    updateReadiness();
    const exportContext=window.OZWorkspace.context('assignments');
    try {
      await window.OZWorkspace.flushSection('assignments');
      const response = await post('/api/assignments/generate',payload);
      const blob = await response.blob();
      const issued = response.headers.get('X-Assignment-Date') || issueDate();
      const next = Number(response.headers.get('X-Next-Sample-Number'));
      let issuedNumbers;
      try { issuedNumbers = JSON.parse(response.headers.get('X-Sample-Numbers') || 'null'); } catch {}
      if (!Array.isArray(issuedNumbers) || issuedNumbers.length !== items.length) issuedNumbers = items.map(item=>previewNumber(state.items.indexOf(item)));
      items.forEach((item,index) => { item.assigned_number = String(issuedNumbers[index]); });
      if (!state.result) state.result = {payload,numbers:issuedNumbers.map(String),date:issued};
      if (Number.isInteger(next) && next > 0) state.nextNumber=next;
      if (state.issueDate === null) state.today=issued;
      renderNumbering();
      renderItems();
      $('#assignment-success').hidden=false;
      const numbers=state.result.numbers;
      $('#assignment-success').innerHTML=`${icon('check')}<div><strong>Завдання сформовано. Номери зразків: ${esc(numbers.slice(0,8).join(', '))}${numbers.length > 8 ? ` та ще ${numbers.length - 8}` : ''}.</strong><br>Дата видачі: ${esc(displayDate(issued))}. Повторне завантаження — у меню «Ще». Уже присвоєні номери зберігаються при виправленні даних і додаванні відділень.</div>`;
      document.dispatchEvent(new CustomEvent('protokol:assignments-ready',{detail:{payload:state.result.payload}}));
      changed();
      await window.OZOffice.deliver(blob,'zavdannia.zip','assignments',exportContext);
      notice('Архів завдань готовий.');
    } catch(error) {
      notice(error.message,true);
      try {
        const response = await api('/api/assignments/numbering');
        const number = await response.json();
        if (number.next_number !== null && number.next_number !== state.nextNumber) {
          state.nextNumber = number.next_number;
          invalidate(); renderNumbering(); renderItems();
          notice('Лічильник оновлено з іншого вікна. Перевірте нові номери та підтвердьте дані знову.');
        }
      } catch {}
    } finally {
      state.busy=false;
      $('#assignment-editor').disabled=false;
      updateReadiness();
    }
  });

  function renderLibrary() {
    const search=$('#assignment-library-search').value.toLocaleLowerCase('uk').trim();
    const dept=$('#assignment-library-dept').value;
    const entries=state.templates.filter(t => (!dept||t.department===dept)&&[t.name,t.product_name,t.standard,...(t.aliases||[])].join(' ').toLocaleLowerCase('uk').includes(search));
    $('#assignment-template-list').innerHTML=entries.map(t=>`<article class="template-row" data-assignment-template="${esc(t.id)}"><div class="word-icon">${icon('file')}<small>DOCX</small></div><div class="template-info"><h3>${esc(t.name)}</h3><p>${esc(t.product_name)}</p>${t.review_note ? `<p class="assignment-template-note">${esc(t.review_note)}</p>` : ''}<div class="template-aliases"><span class="alias-tag assignment-standard-tag">${esc(t.standard)}</span><span class="alias-tag">${esc(deptName(t.department))}</span>${(t.aliases||[]).slice(0,4).map(a=>`<span class="alias-tag">${esc(a)}</span>`).join('')}</div></div><div class="row-actions"><a class="icon-button" href="/api/assignments/templates/${encodeURIComponent(t.id)}/download" title="Завантажити шаблон" aria-label="Завантажити ${esc(t.name)}">${icon('download')}</a><button type="button" class="icon-button assignment-edit-template" title="Редагувати" aria-label="Редагувати ${esc(t.name)}">${icon('edit')}</button><button type="button" class="icon-button danger assignment-delete-template" title="Видалити" aria-label="Видалити ${esc(t.name)}">${icon('trash')}</button></div></article>`).join('');
    $('#assignment-library-empty').hidden=entries.length>0;
  }
  $('#assignment-library-search').addEventListener('input',renderLibrary);
  $('#assignment-library-dept').addEventListener('change',renderLibrary);
  const contentActions = document.createElement('div');
  contentActions.className = 'template-content-actions';
  contentActions.innerHTML = '<button type="button" class="button secondary">Редагувати текст Word</button><button type="button" class="button secondary" data-copy-template>Створити на основі</button><button type="button" class="button secondary" data-template-history>Історія версій</button>';
  $('#assignment-template-form .modal-body').prepend(contentActions);
  contentActions.addEventListener('click', event => {
    const button = event.target.closest('button');
    const source = state.editing;
    if (!button || !source) return;
    async function onSaved(saved) {
        if (saved.id === source.id) {
          state.editing = saved;
          $('#assignment-template-metadata').textContent = `${deptName(saved.department)} · ${saved.standard}`;
          const matchingChanged = saved.standard !== source.standard || saved.product_name !== source.product_name;
          for (const item of state.items) {
            const choice = item.departments[source.department];
            if (matchingChanged) {
              item.matches[source.department] = (item.matches[source.department] || []).filter(match => match.id !== source.id);
              item.reviewMatches[source.department] = (item.reviewMatches[source.department] || []).filter(match => match.id !== source.id);
            }
            if (choice.template_id === source.id) choice.allow_standard_override = false;
          }
          if (state.items.some(item => item.departments[source.department].template_id === source.id)) invalidate();
        } else dialog.close();
        await load();
        notice(button.hasAttribute('data-template-history') ? 'Попередню версію відновлено.' :
          saved.id === source.id ? 'Текст шаблону збережено.' : 'Новий шаблон завдання збережено.');
    }
    if (button.hasAttribute('data-template-history')) window.OZAssignmentTools.history(source, onSaved);
    else window.OZTemplateEditor.open({url:`/api/assignments/templates/${encodeURIComponent(source.id)}/content`,
      name:source.name, copy:button.hasAttribute('data-copy-template'), onSaved});
  });
  function openTemplate(template=null) {
    if (state.busy) return notice('Дочекайтеся завершення поточної операції.', true);
    state.editing=template;
    $('#assignment-template-form').reset();
    $('#assignment-dialog-title').textContent=template?'Редагувати шаблон':'Додати шаблон завдання';
    contentActions.hidden = !template;
    $('#assignment-template-file-label').hidden=!!template;
    $('#assignment-template-file').required=!template;
    $('#assignment-template-name').value=template?.name||'';
    $('#assignment-template-aliases').value=(template?.aliases||[]).join('\n');
    $('#assignment-template-scope').value=template?.product_scope||'';
    $('#assignment-template-department-label').hidden=!!template;
    $('#assignment-template-metadata').hidden=!template;
    $('#assignment-template-metadata').textContent=template?`${deptName(template.department)} · ${template.standard}`:'';
    $('#assignment-template-error').hidden=true;
    dialog.showModal();
  }
  $('#assignment-open-upload').addEventListener('click',()=>openTemplate());
  ['#assignment-dialog-close','#assignment-dialog-cancel'].forEach(id=>$(id).addEventListener('click',()=>dialog.close()));
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  $('#assignment-template-list').addEventListener('click',async event=>{
    const row=event.target.closest('[data-assignment-template]');
    if(!row)return;
    const template=state.templates.find(t=>t.id===row.dataset.assignmentTemplate);
    if(!template)return;
    if(event.target.closest('.assignment-edit-template'))openTemplate(template);
    if(event.target.closest('.assignment-delete-template')){
      if(state.busy)return notice('Дочекайтеся завершення поточної операції.',true);
      if(!window.confirm(`Видалити шаблон «${template.name}»?`))return;
      try{
        await api(`/api/assignments/templates/${encodeURIComponent(template.id)}`,{method:'DELETE'});
        state.items.forEach(item=>DEPTS.forEach(d=>{if(item.departments[d.id].template_id===template.id)selectDepartmentTemplate(item,d.id,'');}));
        invalidate();
        await load();
        notice('Шаблон завдання видалено.');
      }catch(error){notice(error.message,true);}
    }
  });
  $('#assignment-template-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const name=$('#assignment-template-name').value.trim();
    const aliases=[...new Set($('#assignment-template-aliases').value.split(/[,\n]/).map(s=>s.trim()).filter(Boolean))];
    const file=$('#assignment-template-file').files[0];
    const product_scope=$('#assignment-template-scope').value;
    const department=$('#assignment-template-department').value;
    const errorNode=$('#assignment-template-error');
    if(!state.editing&&(!file||!file.name.toLowerCase().endsWith('.docx'))){errorNode.textContent='Виберіть Word-файл .docx.';errorNode.hidden=false;return;}
    if(file?.size>25*1024*1024){errorNode.textContent='Максимальний розмір — 25 МБ.';errorNode.hidden=false;return;}
    $('#assignment-template-save').disabled=true;
    errorNode.hidden=true;
    try{
      if(state.editing)await api(`/api/assignments/templates/${encodeURIComponent(state.editing.id)}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,aliases,product_scope})});
      else{
        const form=new FormData();form.append('file',file);form.append('name',name);form.append('aliases',JSON.stringify(aliases));form.append('product_scope',product_scope);if(department)form.append('department',department);
        await api('/api/assignments/templates',{method:'POST',body:form});
      }
      dialog.close();
      await load();
      notice('Шаблон завдання збережено.');
    }catch(error){errorNode.textContent=error.message;errorNode.hidden=false;}
    finally{$('#assignment-template-save').disabled=false;}
  });
  window.OZWorkspace?.register('assignments',{
    title:'Завдання на дослідження',isBusy:()=>state.busy,
    reset:async()=>{state.audit=null;state.audit_expected=null;clearSampleHistory();state.items=[];state.text='';state.source='';state.sourceGroup='';state.warnings=[];state.initialNumber='';state.issueDate=null;state.issuerId='';if(state.sourceUrl)URL.revokeObjectURL(state.sourceUrl);state.sourceUrl='';$('#assignment-editor').hidden=true;$('#assignment-upload-panel').hidden=false;invalidate();await load();await hydrateNumbers();renderSource();renderNumbering();renderIssuerSummary();renderItems();},
    attachFiles:async()=>{const file=await window.OZWorkspace.sourceFile('assignments',state.source,'source',state.sourceGroup)||await window.OZWorkspace.sourceFile('acts',state.source,'source',state.sourceGroup);if(file){if(state.sourceUrl)URL.revokeObjectURL(state.sourceUrl);state.sourceUrl=URL.createObjectURL(file);renderSource();const link=$('#assignment-source .source-original-link');link.removeAttribute('target');link.download=file.name;link.textContent='Завантажити оригінал акта';}else if(state.sourceHadFile&&!window.OZWorkspace.switching)notice('Для перегляду оригіналу акта оберіть файл повторно.');},
    hasData:() => state.items.length > 0 || !!state.text || !!state.source,
    snapshot:() => state.items.length || state.text || state.source ? ({source:state.source,sourceGroup:state.sourceGroup||'',text:state.text,sourceHadFile:!!state.sourceUrl,warnings:clone(state.warnings),
      ...(state.issueDate === null ? {} : {issueDate:state.issueDate}),
      initialNumber:state.initialNumber,issuerId:state.issuerId,audit:clone(state.audit),audit_expected:state.audit_expected,
      items:state.items.map(item => ({id:item.id,source_location:item.source_location||null,product_name:item.product_name,standard:item.standard,sample_weight:item.sample_weight,sample_number:item.sample_number||'',skipped:item.skipped,allow_number_reuse:!!item.allow_number_reuse,
        sources:clone(item.sources || {}),departments:Object.fromEntries(DEPTS.map(department => {
          const selection = item.departments[department.id];
          return [department.id,{enabled:!!selection.enabled,enabled_by_user:!!selection.enabled_by_user,template_id:selection.template_id,sample_weight:selection.sample_weight,
            weight_edited:!!selection.weight_edited,weight_from_template:!!selection.weight_from_template,
            ...(selection.indicator_edits ? {indicator_edits:clone(selection.indicator_edits)} : {})}];
        }))}))}) : null,
    restore:async data => {
      if (state.busy) throw new Error('Дочекайтеся завершення поточної операції завдань.');
      await load();
      if (!state.loaded) throw new Error('Не вдалося завантажити актуальні шаблони та налаштування завдань.');
      state.audit=window.OZActReview.cleanAudit(data.audit);state.audit_expected=window.OZActReview.cleanExpected(data.audit_expected);
      state.sourceGroup=String(data.sourceGroup||'');
      const warnings = Array.isArray(data.warnings) ? data.warnings.map(String).slice(0,200) : [];
      clearSampleHistory();
      const seen = new Set();
      const choices = new Map();
      state.items = (Array.isArray(data.items) ? data.items : []).slice(0,100).map(saved => {
        const id = typeof saved.id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(saved.id) && !seen.has(saved.id) ? saved.id : uid();
        seen.add(id);
        const item = blankItem({id,source_location:window.OZActReview.cleanLocation(saved.source_location),product_name:String(saved.product_name || '').slice(0,12000),standard:String(saved.standard || '').slice(0,12000),
          sample_weight:String(saved.sample_weight || '').slice(0,12000),sample_number:String(saved.sample_number||'').slice(0,30),skipped:saved.skipped===true,allow_number_reuse:!!saved.allow_number_reuse,sources:saved.sources && typeof saved.sources === 'object' ? clone(saved.sources) : {}});
        choices.set(id,clone(saved.departments || {}));
        return item;
      });
      state.source=String(data.source || '').slice(0,1000);
      state.text=String(data.text || '').slice(0,250000);
      state.initialNumber=String(data.initialNumber || '').slice(0,30);
      issueDateInput.value = data.issueDate ?? state.today;
      state.issueDate = data.issueDate == null ? null : (issueDateInput.validity.valid ? issueDateInput.value : '');
      state.issuerId=state.issuers.some(issuer => issuer.id === data.issuerId) ? data.issuerId : '';
      if (data.issuerId && !state.issuerId) warnings.push('Особу з чернетки вже видалено з довідника. Оберіть її повторно або залиште особу з шаблону.');
      if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
      state.sourceUrl='';
      for (const item of state.items) {
        if (item.product_name.trim() && item.standard.trim()) await findMatches(item,false);
        const savedDepartments=choices.get(item.id);
        DEPTS.forEach(department => {
          const saved=savedDepartments[department.id] || {};
          const selection=item.departments[department.id];
          selection.enabled=!!saved.enabled;
          selection.enabled_by_user=saved.enabled_by_user===true;
          const valid=state.templates.some(template => template.id === saved.template_id && template.department === department.id);
          selectDepartmentTemplate(item,department.id,valid ? saved.template_id : '');
          selection.indicator_edits = valid ? savedIndicatorEdits(saved.indicator_edits) : null;
          if (saved.template_id && !valid) warnings.push(`Зразок «${item.product_name || 'без назви'}»: збережений шаблон (${department.short}) відсутній або належить іншому відділенню.`);
          selection.weight_edited=!!saved.weight_edited;
          selection.weight_from_template=!!saved.weight_from_template;
          if (selection.weight_edited) {
            selection.sample_weight=String(saved.sample_weight ?? '').slice(0,12000);
            selection.weight_source={kind:'manual',label:'Введено вручну'};
          } else syncDepartmentWeight(item,department.id);
          // Review confirmations are deliberately never restored.
          selection.allow_standard_override=false;
        });
      }
      state.warnings=warnings;
      $('#assignment-raw-text').value=state.text;
      $('#assignment-warnings').hidden=!warnings.length;
      $('#assignment-warnings').innerHTML=`<strong>Перевірте перед видачею завдань</strong><ul>${warnings.map(value => `<li>${esc(value)}</li>`).join('')}</ul>`;
      $('#assignment-editor').hidden=!state.items.length;
      $('#assignment-upload-panel').hidden=!!state.items.length;
      $('#assignment-processing').hidden=true;
      switchTab(false);
      invalidate();
      await hydrateNumbers();
      renderSource(); renderNumbering(); renderIssuerSummary(); renderItems();
      state.sourceHadFile=!!data.sourceHadFile;
    },
    issues:reviewIssues,
    reveal:revealIssue
  });

  window.OZActReview.register('assignments',{
    root:'#assignment-editor',panel:'#assignment-warnings',
    get:()=>state,issues:reviewIssues,
    selector:(item,field)=>['product_name','standard','sample_weight'].includes(field)?`${itemSelector(item)} [data-assignment-field="${field}"]`:null,
    card:item=>itemSelector(item),
    ocrFields:[['product_name','Назва зразка'],['standard','НД на відповідність'],['sample_weight','Спільна вага та кількість']],
    applyOCR:(id,field,value,expected)=>{
      const item=state.items.find(item=>item.id===id);
      if(!item||String(item[field]||'')!==expected)throw new Error('Поле змінилося після початку розпізнавання. Ваші правки збережено; повторіть перевірку фрагмента.');
      item[field]=value;item.sources||={};item.sources[field]={kind:'act',label:'Повторне розпізнавання',source:state.source};
      if(field==='product_name'||field==='standard'){
        item.matches={};item.reviewMatches={};item.remembered={};item.matched=false;
        DEPTS.forEach(department=>{item.departments[department.id].allow_standard_override=false;});
      }
      invalidate();renderItems();
    },
    setExpected:value=>{state.audit_expected=value;invalidate();updateReadiness();}
  });
})();
