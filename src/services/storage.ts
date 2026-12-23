import { AIModelType, AppSettings, Conversation, UserProfile } from '../types';

/** Everything personal stays in this browser. */
function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(`neo_${key}`) || 'null');
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(`neo_${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage is full or blocked
  }
}

export const MODELS: { id: AIModelType; title: string; desc: string; tag: string }[] = [
  { id: 'gemini-3.8-flash', title: 'Gemini 3.8 Flash', desc: 'Good for most questions', tag: 'RECOMMENDED' },
  { id: 'gemini-3.5-flash-lite', title: 'Gemini 3.5 Flash-Lite', desc: 'Fastest, for short questions', tag: 'FAST' },
  { id: 'gemini-flash-latest', title: 'Gemini Flash (Latest)', desc: "Always Google's newest Flash model", tag: 'LATEST' },
  { id: 'gemini-3.1-pro-preview', title: 'Gemini 3.1 Pro (Preview)', desc: 'For harder problems, slower', tag: 'DEEP THINKING' },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'futuristic-dark',
  language: 'en',
  soundEffects: true,
  notifications: true,
  aiResponseStyle: 'balanced',
  aiModel: 'gemini-3.8-flash',
  creativityLevel: 0.7,
  autoSpeak: false,
  voiceGender: 'female',
  voiceSpeed: 1.0,
  thinkingLevel: 'LOW',
  streamResponses: true,
};

export const newProfile = (): UserProfile => ({
  id: 'local',
  name: 'Guest',
  email: '',
  role: '',
  title: '',
  joinedDate: new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
  stats: { totalConversations: 0, totalMessages: 0, voiceMinutes: 0, queriesToday: 0 },
});

export const storage = {
  loadConversations(): Conversation[] {
    const list = read<Conversation[]>('conversations');
    if (!Array.isArray(list)) return [];
    // A reply that was still arriving when the page closed cannot continue
    return list.map((c) => ({
      ...c,
      messages: c.messages
        .filter((m) => m.content || m.role === 'user')
        .map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
    }));
  },
  saveConversations: (list: Conversation[]) => write('conversations', list),

  loadSettings(): AppSettings {
    const saved = { ...DEFAULT_SETTINGS, ...read<AppSettings>('settings') };
    if (!MODELS.some((m) => m.id === saved.aiModel)) saved.aiModel = DEFAULT_SETTINGS.aiModel;
    return saved;
  },
  saveSettings: (settings: AppSettings) => write('settings', settings),

  loadProfile: (): UserProfile => read<UserProfile>('profile') || newProfile(),
  saveProfile: (profile: UserProfile) => write('profile', profile),
};
