'use strict';
(() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal template-text-editor';
  dialog.setAttribute('aria-labelledby', 'template-text-title');
  dialog.innerHTML = `<form>
    <div class="modal-heading"><div><h2 id="template-text-title"></h2><p data-editor-name></p></div>
      <button type="button" class="icon-button" data-editor-close aria-label="Закрити">×</button></div>
    <div class="modal-body">
      <label class="field" data-editor-copy-label hidden><span>Назва нового шаблону</span><input name="copy-name" maxlength="250"></label>
      <label class="field" data-editor-file-label><span>Або замініть Word-файл</span><input name="file" type="file" accept=".docx"></label>
      <fieldset data-editor-text>
        <label class="field" data-editor-part><span>Частина документа</span><select name="part">
          <option value="">Увесь документ</option><option value="body">Основний текст</option>
          <option value="header">Верхній колонтитул</option><option value="footer">Нижній колонтитул</option>
        </select></label>
        <div class="template-text-tools">
          <label class="field"><span>Знайти точний текст</span><input type="search" name="find"></label>
          <label class="field"><span>Замінити на</span><input name="replacement"></label>
          <button type="button" class="button secondary" data-editor-replace>Замінити всі</button>
        </div>
        <p class="template-text-help"></p>
        <div class="template-text-blocks" data-editor-blocks role="region" aria-label="Абзаци шаблону"></div>
        <p data-editor-matches role="status"></p>
      </fieldset>
      <p data-editor-status class="field-error" role="alert" hidden></p>
    </div>
    <div class="modal-footer"><button type="button" class="button secondary" data-editor-close>Скасувати</button>
      <button type="submit" class="button primary" data-editor-save>Зберегти</button></div>
  </form>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const form = $('form');
  const find = form.elements.namedItem('find');
  const part = form.elements.namedItem('part');
  const copyName = form.elements.namedItem('copy-name');
  const file = form.elements.namedItem('file');
  const save = $('[data-editor-save]');
  const parts = {body:'Текст', header:'Верхній колонтитул', footer:'Нижній колонтитул'};
  let current = null;
  let saving = false;

  function status(message) {
    $('[data-editor-status]').textContent = message;
    $('[data-editor-status]').hidden = !message;
  }
  function updateControls() {
    const ready = Boolean(current?.revision) && !saving;
    $('[data-editor-text]').disabled = !ready || Boolean(file.files.length);
    file.disabled = !ready;
    copyName.disabled = !ready;
    save.disabled = !ready;
    save.textContent = saving ? 'Зберігаємо…' : current?.copy ? 'Створити шаблон' : 'Зберегти зміни';
  }
  function filter() {
    let visible = 0;
    for (const row of current.rows) {
      row.label.hidden = Boolean(part.value && row.part !== part.value) || !row.input.value.includes(find.value);
      if (!row.label.hidden) visible++;
    }
    $('[data-editor-matches]').textContent = find.value ? `Абзаців зі збігом: ${visible}` : visible ? '' : 'У вибраній частині немає тексту.';
    $('[data-editor-replace]').disabled = !find.value || !visible;
  }
  async function request(url, options) {
    const response = await fetch(url, options);
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof value.detail === 'string' ? value.detail : 'Не вдалося зберегти або прочитати шаблон.');
    return value;
  }
  function close() { if (!saving) dialog.close(); }
  dialog.querySelectorAll('[data-editor-close]').forEach(button => button.addEventListener('click', close));
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => { if (!dialog.open) current = null; });
  file.addEventListener('change', updateControls);
  part.addEventListener('change', filter);
  find.addEventListener('input', filter);
  $('[data-editor-replace]').addEventListener('click', () => {
    if (!find.value) return;
    const replacement = form.elements.namedItem('replacement').value;
    let count = 0;
    for (const row of current.rows) {
      if (part.value && row.part !== part.value) continue;
      const segments = row.input.value.split(find.value);
      count += segments.length - 1;
      row.input.value = segments.join(replacement);
    }
    find.value = '';
    filter();
    $('[data-editor-matches]').textContent = `Замінено в чернетці: ${count}`;
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled || !form.reportValidity()) return;
    const session = current;
    saving = true;
    status('');
    updateControls();
    try {
      const changes = Object.fromEntries(session.rows.filter(row => row.input.value !== row.text)
        .map(row => [row.id, row.input.value]));
      if (session.draft) {
        await session.onSaved({revision:session.revision, changes});
        dialog.close();
        return;
      }
      let options;
      if (file.files.length) {
        const body = new FormData();
        body.append('file', file.files[0]);
        body.append('revision', session.revision);
        options = {method:'PUT', body};
      } else {
        options = {method:'PATCH', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({revision:session.revision, changes, copy_name:session.copy ? copyName.value : null})};
      }
      const saved = await request(session.url, options);
      dialog.close();
      await session.onSaved(saved);
    } catch (error) { status(error.message); }
    finally { saving = false; updateControls(); }
  });

  window.OZTemplateEditor = {async open({url, name, copy=false, draft=false, edits=null, onSaved}) {
    if (dialog.open || saving) return;
    const session = {url, copy, draft, onSaved, rows:[], revision:''};
    current = session;
    form.reset();
    copyName.required = copy;
    if (copy) copyName.value = (name.slice(0, 240) + ' — копія');
    $('[data-editor-copy-label]').hidden = !copy;
    $('[data-editor-file-label]').hidden = copy || draft;
    $('[data-editor-part]').hidden = draft;
    $('.template-text-help').textContent = draft ? 'Правки застосовуються до цього зразка й відділення.' :
      'Оформлення Word зберігається. Залишайте позначки полів для автоматичного заповнення.';
    $('#template-text-title').textContent = draft ? 'Показники та методи завдання' : copy ? 'Створити на основі шаблону' : 'Редагувати текст Word';
    $('[data-editor-name]').textContent = name;
    $('[data-editor-blocks]').replaceChildren();
    $('[data-editor-matches]').textContent = 'Завантажуємо текст…';
    status('');
    updateControls();
    dialog.showModal();
    try {
      const data = await request(url);
      if (current !== session || !dialog.open) return;
      const blocks = document.createDocumentFragment();
      for (const paragraph of data.paragraphs) {
        const label = document.createElement('label');
        label.className = 'field';
        const title = document.createElement('span');
        title.textContent = `${parts[paragraph.part]} · абзац ${paragraph.id + 1}`;
        const input = document.createElement('textarea');
        input.rows = paragraph.text.length > 180 ? 3 : 2;
        input.value = paragraph.text;
        const originalText = input.value;
        if (edits?.revision === data.revision && Object.hasOwn(edits.changes, paragraph.id)) {
          input.value = edits.changes[paragraph.id];
        }
        label.append(title, input);
        blocks.append(label);
        session.rows.push({...paragraph, text:originalText, label, input});
      }
      $('[data-editor-blocks]').append(blocks);
      session.revision = data.revision;
      filter();
      updateControls();
      if (edits && edits.revision !== data.revision) {
        status('Шаблон змінився. Перевірте показники перед збереженням. Попередні правки: ' +
          Object.values(edits.changes).join(' · '));
      }
      (copy ? copyName : find).focus();
    } catch (error) {
      if (current !== session || !dialog.open) return;
      $('[data-editor-matches]').textContent = '';
      status(error.message);
    }
  }};
})();
