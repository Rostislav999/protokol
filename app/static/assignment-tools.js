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
  const body = $('.modal-body');
  let current;
  function open(title, opener) {
    if (dialog.open) return null;
    if (current) release();
    const session = {pending:false, opener};
    current = session;
    $('#assignment-tools-title').textContent = title;
    content.replaceChildren();
    status('Завантажуємо…');
    dialog.showModal();
    body.scrollTop = 0;
    return session;
  }
  function active(session) { return dialog.open && current === session; }
  function status(message, error=false) {
    const node = $('[data-tools-status]');
    node.className = error ? 'notice warning' : '';
    node.textContent = message;
    node.hidden = !message;
  }
  function release() {
    const session = current;
    current = null;
    session?.request?.abort();
    if (session?.imageURL) URL.revokeObjectURL(session.imageURL);
    $('.assignment-draft-preview')?.previewObserver?.disconnect();
    content.replaceChildren();
    if (session?.opener?.isConnected) session.opener.focus({preventScroll:true});
  }
  function close() {
    if (!dialog.open || current?.pending) return;
    dialog.close();
    release();
  }
  dialog.querySelectorAll('[data-tools-close]').forEach(button => button.onclick = close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('close', () => { if (!dialog.open && current) release(); });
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

  async function pdfPreview(session, word, label, office) {
    const {signal} = session.request;
    const form = new FormData();
    form.append('file', word, 'assignment.docx');
    const pdf = await (await response('/api/word/pdf', {method:'POST',body:form,signal})).blob();
    if (!active(session)) return;

    const navigation = document.createElement('div');
    navigation.className = 'assignment-preview-pages';
    const previous = button('Попередня');
    const following = button('Наступна');
    const position = document.createElement('output');
    navigation.append(previous, position, following);
    let page = 0, pages = 0;

    async function showPage(number) {
      previous.disabled = following.disabled = true;
      status('Завантажуємо…');
      let url;
      try {
        const fields = new FormData();
        fields.append('file', pdf, 'assignment.pdf');
        fields.append('page', String(number));
        const result = await response('/api/word/preview-page', {method:'POST',body:fields,signal});
        const count = Number(result.headers.get('X-Page-Count'));
        if (!Number.isInteger(count) || count < number) throw new Error('Не вдалося визначити кількість сторінок PDF.');
        url = URL.createObjectURL(await result.blob());
        const image = new Image();
        image.alt = `Завдання, сторінка ${number}`;
        image.className = 'assignment-page-image';
        image.src = url;
        await image.decode().catch(() => { throw new Error('Не вдалося відобразити сторінку PDF.'); });
        if (!active(session)) return;
        if (page) {
          content.lastElementChild.replaceWith(image);
        } else {
          if (count > 1) content.append(navigation);
          content.append(image);
        }
        if (session.imageURL) URL.revokeObjectURL(session.imageURL);
        session.imageURL = url;
        page = number;
        pages = count;
        position.textContent = `Сторінка ${page} з ${pages}`;
        status(`${label} · Сторінок ${pages} · ${office.label}`, pages > 1);
        body.scrollTop = 0;
      } catch (error) {
        if (!active(session)) return;
        if (!page) throw error;
        status(`Сторінка ${number} не відкрилася. ${error.message}`, true);
      } finally {
        if (url && session.imageURL !== url) URL.revokeObjectURL(url);
        previous.disabled = page <= 1;
        following.disabled = page >= pages;
      }
    }

    previous.onclick = () => showPage(page - 1);
    following.onclick = () => showPage(page + 1);
    await showPage(1);
  }

  async function preview(label, data, opener) {
    const session = open('Попередній перегляд завдання', opener);
    if (!session) return;
    session.request = new AbortController();
    try {
      const word = await (await response('/api/assignments/preview', {...json(data), signal:session.request.signal})).blob();
      if (!active(session)) return;
      const office = window.OZOffice?.status || await window.OZOffice?.ready;
      if (!active(session)) return;
      let notice = '';
      if (office?.available) {
        try {
          await pdfPreview(session, word, label, office);
          return;
        } catch (error) { notice = ' · ' + error.message; }
      }
      if (!active(session)) return;
      const pane = document.createElement('div');
      pane.className = 'word-preview assignment-draft-preview';
      content.append(pane);
      const pages = await window.OZDocumentPreview.render(await word.arrayBuffer(), pane);
      if (active(session)) status(`${label} · Орієнтовно ${pages} стор.${notice}`, Boolean(notice));
      else pane.previewObserver?.disconnect();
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
