type ThemeChoice = 'auto' | 'dark' | 'light';

interface Window {
  theme: { get(): ThemeChoice; set(choice: ThemeChoice): void };
}
