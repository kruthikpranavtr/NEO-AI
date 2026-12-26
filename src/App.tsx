import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { LoadingAnimation } from './components/LoadingAnimation';
import { Home } from './pages/Home';
import { Chat } from './pages/Chat';
import { History } from './pages/History';
import { Profile } from './pages/Profile';
import { Settings } from './pages/Settings';
import { AICoreState, AppSettings, ChatMessage, Conversation, PageView, UserProfile } from './types';
import { api } from './services/api';
import { storage } from './services/storage';
import { voiceService } from './services/voice';
import { soundFX } from './services/audioFx';

export default function App() {
  const [isInitializing, setIsInitializing] = useState(true);
  const [activePage, setActivePage] = useState<PageView>('home');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [coreState, setCoreState] = useState<AICoreState>('idle');
  
  // Voice states
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingText, setSpeakingText] = useState<string | null>(null);

  // Conversations & active chat
  const [conversations, setConversations] = useState<Conversation[]>(storage.loadConversations);
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(() => conversations[0]?.id);
  const activeConversation = conversations.find((c) => c.id === activeConversationId) || null;

  // Profile & Settings
  const [savedProfile, setProfile] = useState<UserProfile>(storage.loadProfile);
  const [settings, setSettings] = useState<AppSettings>(storage.loadSettings);

  const today = new Date().toDateString();
  const allMessages = conversations.flatMap((c) => c.messages);
  const profile: UserProfile = {
    ...savedProfile,
    stats: {
      totalConversations: conversations.length,
      totalMessages: allMessages.length,
      voiceMinutes: savedProfile.stats.voiceMinutes,
      queriesToday: allMessages.filter((m) => m.role === 'user' && new Date(m.timestamp).toDateString() === today).length,
    },
  };

  const [soundEnabled, setSoundEnabled] = useState(settings.soundEffects);
  const voiceStartTimeRef = useRef<number | null>(null);

  // Keep this browser's copy up to date. While a reply streams in, wait until it is complete.
  const isReplying = conversations.some((c) => c.messages.some((m) => m.isStreaming));
  useEffect(() => {
    if (!isReplying) storage.saveConversations(conversations);
  }, [conversations, isReplying]);
  useEffect(() => {
    storage.saveSettings(settings);
    soundFX.enabled = settings.soundEffects;
  }, [settings]);
  useEffect(() => {
    storage.saveProfile(savedProfile);
  }, [savedProfile]);

  // Update soundFX sync
  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    setSettings((prev) => ({ ...prev, soundEffects: next }));
  };

  // Switch/Create new chat
  const handleNewChat = useCallback(() => {
    voiceService.stopSpeaking();
    setIsSpeaking(false);
    setCoreState('idle');
    // The conversation is created with its first message, so empty chats do not pile up
    setActiveConversationId(undefined);
    setActivePage('home');
  }, []);

  // Select existing conversation
  const handleSelectConversation = useCallback((id: string) => {
    voiceService.stopSpeaking();
    setIsSpeaking(false);
    setActiveConversationId(id);
    setActivePage('chat');
  }, []);

  // Rename conversation
  const handleRenameConversation = (id: string, newTitle: string) => {
    if (!newTitle.trim()) return;
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title: newTitle.trim() } : c)));
  };

  // Delete conversation
  const handleDeleteConversation = (id: string) => {
    const nextList = conversations.filter((c) => c.id !== id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeConversationId === id) {
      setActiveConversationId(nextList[0]?.id);
      if (!nextList.length) setActivePage('home');
    }
  };

  // Clear all conversations
  const handleClearAllConversations = () => {
    if (!window.confirm('Delete all conversations? This cannot be undone.')) return;
    setConversations([]);
    setActiveConversationId(undefined);
    setActivePage('home');
  };

  // Text-to-Speech reading
  const handleSpeakText = (text: string) => {
    if (!text) return;
    setSpeakingText(text);
    setIsSpeaking(true);
    setCoreState('speaking');

    voiceService.speak(text, {
      rate: settings.voiceSpeed,
      onStart: () => {
        setIsSpeaking(true);
        setCoreState('speaking');
      },
      onEnd: () => {
        setIsSpeaking(false);
        setSpeakingText(null);
        setCoreState('idle');
      },
      onError: () => {
        setIsSpeaking(false);
        setSpeakingText(null);
        setCoreState('idle');
      },
    });
  };

  const handleStopSpeaking = () => {
    voiceService.stopSpeaking();
    setIsSpeaking(false);
    setSpeakingText(null);
    setCoreState('idle');
  };

  // Main Send Message Handler
  const handleSendMessage = async (text: string, earlier?: ChatMessage[]) => {
    if (!text.trim() || isReplying) return;

    // Stop speaking if playing
    handleStopSpeaking();

    // Ensure we have an active conversation
    let convId = activeConversationId;
    let targetConv = conversations.find((c) => c.id === convId);

    if (!convId || !targetConv) {
      convId = `conv-${Date.now()}`;
      targetConv = {
        id: convId,
        title: text.slice(0, 32) + (text.length > 32 ? '...' : ''),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [],
        messageCount: 0,
      };
      setConversations((prev) => [targetConv!, ...prev]);
      setActiveConversationId(convId);
    }

    // What NEO should remember: earlier questions that got a real answer, and those answers
    const past = (earlier ?? targetConv.messages).filter((m) => m.content && m.role !== 'system');
    const history = past
      .filter((m, i) => !m.isError && !(m.role === 'user' && past[i + 1]?.isError))
      .map(({ role, content }) => ({ role, content }));

    // Switch to chat view
    setActivePage('chat');

    const userMessageId = `msg-user-${Date.now()}`;
    const userMessage: ChatMessage = {
      id: userMessageId,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };

    const assistantPlaceholderId = `msg-neo-${Date.now() + 1}`;
    const assistantMessage: ChatMessage = {
      id: assistantPlaceholderId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      model: settings.aiModel,
      isStreaming: true,
    };

    // Optimistically update conversation state
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id === convId) {
          const isFirstMessage = c.messages.length === 0;
          return {
            ...c,
            title: isFirstMessage ? text.slice(0, 32) + (text.length > 32 ? '...' : '') : c.title,
            updatedAt: new Date().toISOString(),
            messages: [...c.messages, userMessage, assistantMessage],
            messageCount: c.messages.length + 2,
          };
        }
        return c;
      })
    );

    // Set core state to thinking
    setCoreState('thinking');

    try {
      if (settings.streamResponses) {
        let accumulatedText = '';

        api.streamMessage(
          {
            message: text,
            history,
            model: settings.aiModel,
            style: settings.aiResponseStyle,
            creativityLevel: settings.creativityLevel,
            thinkingLevel: settings.thinkingLevel,
          },
          // onChunk
          (chunk) => {
            accumulatedText += chunk;
            setConversations((prev) =>
              prev.map((c) => {
                if (c.id === convId) {
                  return {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === assistantPlaceholderId
                        ? { ...m, content: accumulatedText, isStreaming: true }
                        : m
                    ),
                  };
                }
                return c;
              })
            );
          },
          // onDone
          (doneData) => {
            setCoreState('idle');
            soundFX.playReceive();

            setConversations((prev) =>
              prev.map((c) => {
                if (c.id === convId) {
                  return {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === assistantPlaceholderId
                        ? { ...m, content: accumulatedText, ...doneData, isStreaming: false }
                        : m
                    ),
                  };
                }
                return c;
              })
            );

            // Auto-speak if enabled
            if (settings.autoSpeak && accumulatedText) {
              handleSpeakText(accumulatedText);
            }
          },
          // onError
          (errorMsg) => {
            setCoreState('error');
            soundFX.playError();
            setConversations((prev) =>
              prev.map((c) => {
                if (c.id === convId) {
                  return {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === assistantPlaceholderId
                        ? {
                            ...m,
                            content: accumulatedText ? `${accumulatedText}\n\n⚠️ The answer stopped early: ${errorMsg}` : `⚠️ ${errorMsg}`,
                            isError: true,
                            isStreaming: false,
                          }
                        : m
                    ),
                  };
                }
                return c;
              })
            );
            setTimeout(() => setCoreState('idle'), 3500);
          }
        );
      } else {
        // Standard REST POST
        const res = await api.sendMessage({
          message: text,
          history,
          model: settings.aiModel,
          style: settings.aiResponseStyle,
          creativityLevel: settings.creativityLevel,
          thinkingLevel: settings.thinkingLevel,
        });

        setCoreState('idle');
        soundFX.playReceive();

        setConversations((prev) =>
          prev.map((c) => {
            if (c.id === convId) {
              return {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === assistantPlaceholderId
                    ? {
                        ...m,
                        content: res.response,
                        model: res.model,
                        live: res.live,
                        sources: res.sources,
                        searchHtml: res.searchHtml,
                        tokensEstimate: res.tokensEstimate,
                        isStreaming: false,
                      }
                    : m
                ),
              };
            }
            return c;
          })
        );

        if (settings.autoSpeak && res.response) {
          handleSpeakText(res.response);
        }
      }
    } catch (err: unknown) {
      setCoreState('error');
      soundFX.playError();
      const errMessage = err instanceof Error ? err.message : 'Unknown communication failure';
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id === convId) {
            return {
              ...c,
              messages: c.messages.map((m) =>
                m.id === assistantPlaceholderId
                  ? {
                      ...m,
                      content: `⚠️ ${errMessage}`,
                      isError: true,
                      isStreaming: false,
                    }
                  : m
              ),
            };
          }
          return c;
        })
      );
      setTimeout(() => setCoreState('idle'), 3500);
    }
  };

  // Regenerate response
  const handleRegenerate = async (messageId: string) => {
    if (!activeConversation) return;
    const msgIndex = activeConversation.messages.findIndex((m) => m.id === messageId);
    if (msgIndex <= 0) return;

    const previousUserMsg = activeConversation.messages[msgIndex - 1];
    if (previousUserMsg && previousUserMsg.role === 'user') {
      // Remove current assistant msg and resend
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id === activeConversation.id) {
            return {
              ...c,
              messages: c.messages.slice(0, msgIndex - 1),
            };
          }
          return c;
        })
      );
      handleSendMessage(previousUserMsg.content, activeConversation.messages.slice(0, msgIndex - 1));
    }
  };

  // Delete message
  const handleDeleteMessage = (messageId: string) => {
    if (!activeConversation) return;
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id === activeConversation.id) {
          return {
            ...c,
            messages: c.messages.filter((m) => m.id !== messageId),
          };
        }
        return c;
      })
    );
  };

  // Voice Microphone Toggle
  const handleToggleVoice = () => {
    if (isListening) {
      voiceService.stopListening();
      setIsListening(false);
      setCoreState('idle');
      if (voiceStartTimeRef.current) {
        const mins = (Date.now() - voiceStartTimeRef.current) / 60000;
        setProfile((p) => ({
          ...p,
          stats: { ...p.stats, voiceMinutes: Math.round((p.stats.voiceMinutes + mins) * 10) / 10 },
        }));
      }
    } else {
      voiceStartTimeRef.current = Date.now();
      setIsListening(true);
      setCoreState('listening');

      const started = voiceService.startListening(
        (transcript, isFinal) => {
          if (isFinal && transcript.trim()) {
            setIsListening(false);
            setCoreState('idle');
            handleSendMessage(transcript.trim());
          }
        },
        () => {
          setIsListening(true);
          setCoreState('listening');
        },
        () => {
          setIsListening(false);
          setCoreState('idle');
        },
        (errorMsg) => {
          setIsListening(false);
          setCoreState('error');
          setTimeout(() => setCoreState('idle'), 2500);
        }
      );

      if (!started) {
        setIsListening(false);
        setCoreState('idle');
      }
    }
  };

  // Update user profile
  const handleUpdateProfile = async (updated: Partial<UserProfile>) => {
    setProfile((prev) => ({ ...prev, ...updated }));
  };

  // Update settings
  const handleUpdateSettings = async (newSettings: Partial<AppSettings>) => {
    const merged = { ...settings, ...newSettings };
    setSettings(merged);
    if (newSettings.soundEffects !== undefined) {
      setSoundEnabled(newSettings.soundEffects);
    }
  };

  // Initial Loading Screen
  if (isInitializing) {
    return <LoadingAnimation onComplete={() => setIsInitializing(false)} />;
  }

  return (
    <div id="neo-root-app" className="relative flex h-screen w-screen overflow-hidden bg-[#05090a] bg-cyber-grid text-slate-100 font-space selection:bg-purple-500 selection:text-black">
      
      {/* Background Cyber Ambient Lights */}
      <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-purple-600/10 rounded-full blur-[140px] pointer-events-none" />
      <div className="absolute bottom-0 right-1/4 w-[500px] h-[500px] bg-cyan-600/10 rounded-full blur-[140px] pointer-events-none" />

      {/* Collapsible Sidebar */}
      <Sidebar
        isOpen={isSidebarOpen}
        onToggle={() => setIsSidebarOpen(!isSidebarOpen)}
        conversations={conversations}
        activeConversationId={activeConversationId}
        activePage={activePage}
        onNavigate={(page) => {
          setActivePage(page);
          if (window.innerWidth < 1024) setIsSidebarOpen(false);
        }}
        onSelectConversation={handleSelectConversation}
        onNewChat={handleNewChat}
        onDeleteConversation={handleDeleteConversation}
        onRenameConversation={handleRenameConversation}
      />

      {/* Main Content Area */}
      <div className="relative flex-1 flex flex-col h-full overflow-hidden">
        {/* Top Header */}
        <Header
          onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
          coreState={coreState}
          activePage={activePage}
          onNavigate={setActivePage}
          soundEnabled={soundEnabled}
          onToggleSound={toggleSound}
        />

        {/* Dynamic Page Views */}
        <main className="flex-1 h-full overflow-y-auto overflow-x-hidden relative z-10">
          {activePage === 'home' && (
            <Home
              coreState={coreState}
              onSelectPrompt={(p) => handleSendMessage(p)}
              isListening={isListening}
              isSpeaking={isSpeaking}
              onToggleVoice={handleToggleVoice}
              onCoreClick={() => {
                if (!isListening && !isSpeaking && coreState === 'idle') {
                  setCoreState('thinking');
                  setTimeout(() => setCoreState('idle'), 1500);
                }
              }}
            />
          )}

          {activePage === 'chat' && (
            <Chat
              conversation={activeConversation}
              coreState={coreState}
              isListening={isListening}
              isSpeaking={isSpeaking}
              onToggleVoice={handleToggleVoice}
              onSendMessage={(m) => handleSendMessage(m)}
              onRegenerate={handleRegenerate}
              onDeleteMessage={handleDeleteMessage}
              onSpeakText={handleSpeakText}
              onStopSpeaking={handleStopSpeaking}
              selectedModel={settings.aiModel}
              onChangeModel={(m) => handleUpdateSettings({ aiModel: m })}
              onCoreClick={() => {
                if (!isListening && !isSpeaking && coreState === 'idle') {
                  setCoreState('thinking');
                  setTimeout(() => setCoreState('idle'), 1500);
                }
              }}
              speakingMessageText={speakingText}
            />
          )}

          {activePage === 'history' && (
            <History
              conversations={conversations}
              onSelectConversation={handleSelectConversation}
              onDeleteConversation={handleDeleteConversation}
              onRenameConversation={handleRenameConversation}
              onClearAll={handleClearAllConversations}
            />
          )}

          {activePage === 'profile' && (
            <Profile
              profile={profile}
              onUpdateProfile={handleUpdateProfile}
            />
          )}

          {activePage === 'settings' && (
            <Settings
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onClearAllHistory={handleClearAllConversations}
            />
          )}
        </main>
      </div>

    </div>
  );
}
