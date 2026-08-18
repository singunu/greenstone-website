/* 공통 — 모바일 메뉴 토글 · 현재 페이지 하이라이트 */
(function(){
  var burger = document.getElementById('burger'), mnav = document.getElementById('mnav');
  if (burger && mnav){
    burger.addEventListener('click', function(){
      var open = mnav.classList.toggle('is-open');
      burger.setAttribute('aria-expanded', open);
      mnav.setAttribute('aria-hidden', !open);
      document.documentElement.classList.toggle('mnav-lock', open);
    });
  }
  // ?probe=1 — 헤드리스 레이아웃 진단: 문서 폭을 title로 노출
  if (/[?&]probe=1/.test(location.search)){
    setTimeout(function(){
      var lede = document.querySelector('.phead .lede');
      document.title = 'SW' + document.documentElement.scrollWidth +
        ' IW' + window.innerWidth +
        (lede ? ' PW' + Math.round(lede.getBoundingClientRect().width) : '');
    }, 1200);
  }
  var here = location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav__menu a').forEach(function(a){
    if (a.getAttribute('href').replace('./','') === here) a.classList.add('is-here');
  });
})();
