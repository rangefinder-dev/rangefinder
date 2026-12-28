// Small, and all of it optional: the pages read without it.
(() => {
  var root = document.documentElement;
  var base = root.getAttribute('data-base') || '/';

  // Colour scheme: auto, light, dark.
  var toggle = document.querySelector('[data-theme-toggle]');
  var label = document.querySelector('[data-theme-label]');
  function current() {
    var s = root.getAttribute('data-scheme');
    return s === 'light' || s === 'dark' ? s : 'auto';
  }
  function show() {
    if (label) label.textContent = { auto: 'Auto', light: 'Light', dark: 'Dark' }[current()];
    if (toggle) toggle.setAttribute('aria-label', 'Colour scheme: ' + current() + '. Change it.');
  }
  if (toggle) {
    show();
    toggle.addEventListener('click', () => {
      var next = { auto: 'light', light: 'dark', dark: 'auto' }[current()];
      if (next === 'auto') root.removeAttribute('data-scheme');
      else root.setAttribute('data-scheme', next);
      try {
        if (next === 'auto') localStorage.removeItem('scheme');
        else localStorage.setItem('scheme', next);
      } catch (e) {}
      show();
    });
  }

  // Copy buttons on code blocks.
  document.addEventListener('click', (e) => {
    var b = e.target.closest && e.target.closest('[data-copy]');
    if (!b) return;
    var code = b.closest('.code').querySelector('code');
    var done = () => {
      b.textContent = 'Copied';
      setTimeout(() => {
        b.textContent = 'Copy';
      }, 1500);
    };
    if (navigator.clipboard)
      navigator.clipboard.writeText(code.textContent).then(done, () => {
        b.textContent = 'Not copied';
      });
    else b.textContent = 'Not copied';
  });

  // The docs menu is open on a wide screen and shut on a narrow one.
  var nav = document.querySelector('[data-docnav]');
  if (nav) {
    var wide = window.matchMedia('(min-width: 1000px)');
    var sync = () => {
      nav.open = wide.matches;
    };
    sync();
    if (wide.addEventListener) wide.addEventListener('change', sync);
    var cur = nav.querySelector('[aria-current="page"]');
    if (cur && wide.matches) {
      var box = nav;
      if (cur.offsetTop > box.clientHeight / 2) box.scrollTop = cur.offsetTop - 80;
    }
  }
  var ver = document.querySelector('[data-docver]');
  if (ver)
    ver.addEventListener('change', () => {
      window.location.href = ver.value;
    });

  // The focus widget on the home page.
  var focus = document.querySelector('[data-focus]');
  if (focus) {
    var range = focus.querySelector('[data-focus-range]');
    var note = focus.querySelector('[data-focus-note]');
    var apply = () => {
      var v = Number(range.value);
      var off = ((100 - v) / 100) * 14;
      focus.style.setProperty('--off', off.toFixed(1) + 'px');
      var ok = v >= 97;
      focus.classList.toggle('is-focused', ok);
      note.textContent = ok
        ? 'In focus: every example has proof, and a person has decided.'
        : v >= 60
          ? 'Nearly there: the slice asked for one thing and what was built is close to it.'
          : 'Out of focus: what was asked and what was shown do not yet line up.';
    };
    range.value = 12;
    apply();
    range.addEventListener('input', apply);
  }

  // Search.
  var form = document.querySelector('[data-search]');
  if (!form) return;
  var input = form.querySelector('input');
  var list = form.querySelector('.results');
  var index = null;
  var loading = null;
  var selected = -1;
  function load() {
    if (index) return Promise.resolve(index);
    if (!loading)
      loading = fetch(base + 'search-index.json')
        .then((r) => r.json())
        .then((j) => {
          index = j.map((e) => {
            e.words = ' ' + e.w;
            e.tl = e.t.toLowerCase();
            e.hl = e.h.toLowerCase();
            return e;
          });
          return index;
        });
    return loading;
  }
  function score(e, terms) {
    var total = 0;
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      var s = 0;
      if (e.tl.indexOf(t) !== -1) s += 6;
      if (e.hl.indexOf(t) !== -1) s += 5;
      if (e.words.indexOf(' ' + t) !== -1) s += 2;
      if (!s) return 0;
      total += s;
    }
    return total;
  }
  function esc(s) {
    return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  }
  function render(items, q) {
    selected = -1;
    if (!q) {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      return;
    }
    list.innerHTML = items.length
      ? items
          .map(
            (e, i) =>
              '<li role="presentation"><a role="option" id="r' +
              i +
              '" href="' +
              esc(e.u) +
              '"><span class="r-title">' +
              esc(e.t) +
              (e.h ? ': ' + esc(e.h) : '') +
              '</span><span class="r-snip">' +
              esc(e.s) +
              '</span></a></li>',
          )
          .join('')
      : '<li class="r-none" role="presentation">Nothing found for "' + esc(q) + '".</li>';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function run() {
    var q = input.value.trim().toLowerCase();
    if (!q) return render([], '');
    load().then((idx) => {
      var terms = q.split(/\s+/).filter(Boolean);
      var scored = [];
      for (var i = 0; i < idx.length; i++) {
        var s = score(idx[i], terms);
        if (s) scored.push([s, idx[i]]);
      }
      scored.sort((a, b) => b[0] - a[0]);
      render(
        scored.slice(0, 8).map((p) => p[1]),
        q,
      );
    });
  }
  function move(d) {
    var opts = list.querySelectorAll('[role=option]');
    if (!opts.length) return;
    if (selected >= 0) opts[selected].setAttribute('aria-selected', 'false');
    selected = (selected + d + opts.length) % opts.length;
    opts[selected].setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', opts[selected].id);
    opts[selected].scrollIntoView({ block: 'nearest' });
  }
  input.addEventListener('focus', load);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Escape') {
      render([], '');
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    var opts = list.querySelectorAll('[role=option]');
    var pick = opts[selected >= 0 ? selected : 0];
    if (pick) window.location.href = pick.getAttribute('href');
  });
  document.addEventListener('click', (e) => {
    if (!form.contains(e.target)) render([], '');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName)) {
      e.preventDefault();
      input.focus();
    }
  });
})();
