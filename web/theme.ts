// 화면이 그려지기 전에 색을 정해야 번쩍이지 않으므로, 모듈이 아닌 일반 스크립트로 <head>에서 먼저 실행한다.
(() => {
  const KEY = 'theme';
  const light = matchMedia('(prefers-color-scheme: light)');
  const get = (): ThemeChoice => {
    try {
      const saved = localStorage.getItem(KEY);
      return saved === 'dark' || saved === 'light' ? saved : 'auto';
    } catch { return 'auto'; }
  };
  const apply = (choice: ThemeChoice = get()) => {
    const theme = choice === 'auto' ? (light.matches ? 'light' : 'dark') : choice;
    document.documentElement.dataset.theme = theme;
    document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!.content = theme === 'light' ? '#f3eadb' : '#17120e';
  };
  light.addEventListener('change', () => apply());
  window.theme = { get, set(choice: ThemeChoice) { localStorage.setItem(KEY, choice); apply(choice); } };
  apply();
})();
