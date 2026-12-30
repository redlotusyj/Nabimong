type ThemeChoice = 'auto' | 'dark' | 'light';

interface Window {
  dataLayer?: unknown[];
  SpeechRecognition?: new () => import('./voice.ts').Recognition;
  webkitSpeechRecognition?: new () => import('./voice.ts').Recognition;
  theme: { get(): ThemeChoice; set(choice: ThemeChoice): void };
}
