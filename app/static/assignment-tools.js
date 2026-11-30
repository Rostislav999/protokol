'use strict';
(() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal assignment-tools-modal';
  dialog.setAttribute('aria-labelledby','assignment-tools-title');
  dialog.innerHTML = `<div class="modal-heading"><h2 id="assignment-tools-title"></h2>
    <button type="button" class="icon-button" data-tools-close aria-label="Закрити">×</button></div>
    <div class="modal-body"><p data-tools-status role="status"></p><div data-tools-content></div></div>
    <div class="modal-footer"><button type="button" class="button secondary" data-tools-close>Закрити</button></div>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const content = $('[data-tools-content]');
  let current;
  function open(title) {
    if (dialog.open) return null;
    const session = {pending:false, pdf:''};
    current = session;
    $('#assignment-tools-title').textContent = title;
    content.replaceChildren();
    status('Завантажуємо…');
    dialog.showModal();
    return session;
  }
  function active(session) { return dialog.open && current === session; }
  function status(message, error=false) {
    const node = $('[data-tools-status]');
    node.className = error ? 'notice warning' : '';
    node.textContent = message;
    node.hidden = !message;
  }
  function close() { if (!current?.pending) dialog.close(); }
  dialog.querySelectorAll('[data-tools-close]').forEach(button => button.onclick = close);
  dialog.addEventListener('cancel', event => { if (current?.pending) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    if (current?.pdf) URL.revokeObjectURL(current.pdf);
    current = null;
    content.replaceChildren();
  });
  async function response(url, options) {
    const result = await fetch(url, options);
    if (!result.ok) {
      const value = await result.json().catch(() => ({}));
      throw new Error(typeof value.detail === 'string' ? value.detail : 'Не вдалося виконати запит.');
    }
    return result;
  }
  const json = body => ({method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  function button(text, primary=false) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'button ' + (primary ? 'primary' : 'secondary');
    node.textContent = text;
    return node;
  }

  async function preview(label, data) {
    const session = open('Попередній перегляд завдання');
    if (!session) return;
    try {
      const word = await (await response('/api/assignments/preview', json(data))).blob();
      if (!active(session)) return;
      const office = window.OZOffice?.status || await window.OZOffice?.ready;
      let notice = '';
      if (office?.available) {
        try {
          const form = new FormData();
          form.append('file', word, 'assignment.docx');
          const result = await response('/api/word/pdf', {method:'POST',body:form});
          const pdf = await result.blob();
          if (!active(session)) return;
          session.pdf = URL.createObjectURL(pdf);
          const frame = document.createElement('iframe');
          frame.title = 'Заповнене завдання';
          frame.className = 'assignment-pdf-preview';
          frame.src = session.pdf;
          content.append(frame);
          const pages = Number(result.headers.get('X-Page-Count'));
          status(`${label} · Сторінок ${pages} · ${office.label}`, pages > 1);
          return;
        } catch (error) { notice = ' · ' + error.message; }
      }
      if (!active(session)) return;
      const pane = document.createElement('div');
      pane.className = 'word-preview assignment-draft-preview';
      content.append(pane);
      const pages = await window.OZDocumentPreview.render(await word.arrayBuffer(), pane);
      if (active(session)) status(`${label} · Орієнтовно ${pages} стор.${notice}`, Boolean(notice));
    } catch (error) { if (active(session)) status(error.message, true); }
  }

  async function history(template, onSaved) {
    const session = open('Історія шаблону');
    if (!session) return;
    const path = `/api/assignments/templates/${encodeURIComponent(template.id)}/history`;
    try {
      const {versions} = await (await response(path)).json();
      if (!active(session)) return;
      if (!versions.length) { status('Попередніх версій шаблону ще немає.'); return; }
      const label = document.createElement('label');
      label.className = 'field';
      const caption = document.createElement('span');
      caption.textContent = 'Збережена версія';
      const select = document.createElement('select');
      for (const version of versions) select.add(new Option(
        new Date(version.created_at).toLocaleString('uk-UA', {timeZone:'Europe/Kyiv'}) + ' · ' + version.name, version.id));
      label.append(caption, select);
      const diff = document.createElement('pre');
      diff.className = 'assignment-template-diff';
      const restore = button('Відновити версію', true);
      content.append(label, diff, restore);
      let revision;
      async function compare() {
        const version = select.value;
        restore.disabled = true;
        diff.textContent = '';
        status('Порівнюємо версії…');
        try {
          const value = await (await response(path + '/' + version)).json();
          if (!active(session) || select.value !== version) return;
          revision = value.revision;
          diff.textContent = value.diff || 'У тексті змін немає. Версії можуть відрізнятися оформленням.';
          restore.disabled = false;
          status(template.name);
        } catch (error) { if (active(session) && select.value === version) status(error.message, true); }
      }
      select.onchange = compare;
      restore.onclick = async () => {
        session.pending = true;
        restore.disabled = select.disabled = true;
        try {
          const saved = await (await response(path + '/' + select.value + '/restore', json({revision}))).json();
          dialog.close();
          await onSaved(saved);
        } catch (error) { if (active(session)) status(error.message, true); }
        finally { session.pending = false; restore.disabled = select.disabled = false; }
      };
      await compare();
    } catch (error) { if (active(session)) status(error.message, true); }
  }

  async function queue(onOpen) {
    const session = open('Черга актів');
    if (!session) return;
    const labels = {issued:'Завдання видано', ready:'Готовий до перевірки', templates:'Потрібні шаблони',
      review:'Потрібна перевірка даних', updated:'Зміни після видачі', skipped:'Усі зразки пропущено'};
    try {
      if (!window.OZWorkspace.hasPendingDraft('assignments')) await window.OZWorkspace.flushSection('assignments');
      const {acts} = await (await response('/api/assignments/queue')).json();
      if (!active(session)) return;
      status(acts.length ? '' : 'Завантажте акти, щоб побачити їх у черзі.');
      const list = document.createElement('ul');
      list.className = 'assignment-queue-list';
      for (const act of acts) {
        const row = document.createElement('li');
        const details = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = act.title;
        const note = document.createElement('small');
        note.textContent = `${labels[act.status]} · До видачі ${act.active} з ${act.samples}` +
          (act.missing_templates ? ` · Потрібні шаблони або відділення ${act.missing_templates}` : '');
        details.append(title, note);
        const visit = button('Відкрити');
        visit.onclick = async () => {
          if (session.pending) return;
          session.pending = true; visit.disabled = true;
          try { await onOpen(act.id); dialog.close(); }
          catch (error) { status(error.message, true); }
          finally { session.pending = false; visit.disabled = false; }
        };
        row.append(details, visit);
        list.append(row);
      }
      content.append(list);
    } catch (error) { if (active(session)) status(error.message, true); }
  }
  window.OZAssignmentTools = {preview, history, queue};
})();
