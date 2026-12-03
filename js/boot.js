'use strict';

// Script esterno (la CSP della pagina vieta quelli inline): se le librerie PDF
// non si caricano, mostra un avviso invece di lasciare una pagina muta.
window.addEventListener('load', function () {
  if (typeof pdfjsLib === 'undefined' || typeof PDFLib === 'undefined') {
    var banner = document.getElementById('fatalBanner');
    banner.hidden = false;
    banner.textContent = 'Errore di caricamento delle librerie PDF. Ricarica la pagina (Ctrl+F5); se persiste, controlla che la rete non blocchi il sito.';
  }
});
