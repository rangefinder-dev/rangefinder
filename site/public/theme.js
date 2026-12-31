// Runs before the page is drawn: puts the saved colour scheme on <html>, so there is no flash.
try {
  var saved = localStorage.getItem('scheme');
  if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-scheme', saved);
} catch (e) {}
document.documentElement.classList.add('js');
