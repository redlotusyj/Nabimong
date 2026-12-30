type ThemeChoice = 'auto' | 'dark' | 'light';

interface Window {
  SpeechRecognition?: new () => import('./voice.ts').Recognition;
  webkitSpeechRecognition?: new () => import('./voice.ts').Recognition;
  theme: { get(): ThemeChoice; set(choice: ThemeChoice): void };
}
