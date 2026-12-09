import { useState, useEffect, useMemo } from 'react';
import type { CardData } from './types/card';
import { DEFAULT_CARDS } from './data/defaultCards';
import { CardBook } from './components/CardBook';
import { Navbar } from './components/Navbar';
import { CardInspector } from './components/CardInspector';
import { PackOpener } from './components/PackOpener';
import { CardEditorModal } from './components/CardEditorModal';
import { RarityShowcaseSlider } from './components/RarityShowcaseSlider';
import { Home } from './components/Home';
import { PoliciesView } from './components/PoliciesView';
import { SparkleStarsBackground } from './components/SparkleStarsBackground';
import { ChristmasOverlay } from './components/ChristmasOverlay';
import { setSoundEnabled } from './utils/soundEffects';
import { fetchCardsFromSupabase, supabase, rowToCard } from './utils/supabaseClient';
import { supabaseAuth } from './utils/authSupabaseClient';
import { DuplicateExchangeModal } from './components/DuplicateExchangeModal';
import { RedeemCodeModal } from './components/RedeemCodeModal';
import { DailyLoginView } from './components/DailyLoginView';
import { GoldenAlbumUnlockModal } from './components/GoldenAlbumUnlockModal';
import {
  signInWithTwitch,
  signOutUser,
  getUserProfile,
  fetchUserCards,
  fetchUserPacks,
  deductUserPack,
  addCardsToUserCollection,
  unlockFullAlbumForUser,
  calculateDuplicatesSummary,
} from './services/authUserService';
import type { UserProfile, UserPacksCount } from './types/user';
import { saveCardsToIndexedDb } from './utils/cardStorage';

export function App() {
  const [cards, setCards] = useState<CardData[]>(() => {
    try {
      localStorage.removeItem('tokkii_tcg_cards');
      localStorage.removeItem('tokkii_cached_cards_v1');
      localStorage.removeItem('tokkii_cached_cards_v1_time');
    } catch {}
    return DEFAULT_CARDS;
  });

  // User Auth & Collection State
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [userOwnedCardIds, setUserOwnedCardIds] = useState<Set<string>>(new Set());
  const [userCardsMap, setUserCardsMap] = useState<Map<string, number>>(new Map());
  const [userPacks, setUserPacks] = useState<UserPacksCount>({ pack_1: 0, pack_3: 0, pack_5: 0, pack_golden: 0 });
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isDuplicateModalOpen, setIsDuplicateModalOpen] = useState(false);
  const [isRedeemModalOpen, setIsRedeemModalOpen] = useState(false);
  const [goldenUnlockedCard, setGoldenUnlockedCard] = useState<CardData | null>(null);

  // Calculate duplicates summary (memoized to avoid expensive re-calculations on every render)
  const duplicatesSummary = useMemo(
    () => calculateDuplicatesSummary(userCardsMap, cards),
    [userCardsMap, cards]
  );

  // Function to load cards directly from Supabase (Source of Truth - Cero caché)
  const loadCardsFromSupabase = async () => {
    try {
      const dbCards = await fetchCardsFromSupabase(true);
      if (dbCards && dbCards.length > 0) {
        setCards((currentCards) => {
          const defMap = new Map(DEFAULT_CARDS.map((c) => [c.id, c]));
          const currentMap = new Map(currentCards.map((c) => [c.id, c]));
          const merged = dbCards.map((sbCard) => {
            const defCard = defMap.get(sbCard.id);
            const localCard = currentMap.get(sbCard.id);
            const localHasCustom = localCard?.image && !localCard.image.includes('tokkii_photographer.jpg');
            const defHasCustom = defCard?.image && !defCard.image.includes('tokkii_photographer.jpg');
            const sbHasDefault = !sbCard.image || sbCard.image.includes('tokkii_photographer.jpg');
            const finalImage = !sbHasDefault ? sbCard.image : (localHasCustom ? localCard.image : (defHasCustom ? defCard.image : sbCard.image));
            return {
              ...sbCard,
              image: finalImage,
            };
          });
          saveCardsToIndexedDb(merged);
          return merged;
        });
      }
    } catch (err) {
      console.warn('Could not load cards from Supabase, using local fallback:', err);
    }
  };

  // Load user data (profile, cards, packs)
  const loadUserData = async (userId: string) => {
    try {
      const [profile, cardMap, packs] = await Promise.all([
        getUserProfile(userId),
        fetchUserCards(userId),
        fetchUserPacks(userId),
      ]);
      if (profile) setUserProfile(profile);
      setUserCardsMap(cardMap);
      setUserOwnedCardIds(new Set(cardMap.keys()));
      setUserPacks(packs);
    } catch (err) {
      console.warn('Error loading user profile and collection:', err);
    }
  };

  // Auth state listener & Twitch session
  useEffect(() => {
    supabaseAuth.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        loadUserData(session.user.id);
      }
    });

    const {
      data: { subscription },
    } = supabaseAuth.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        loadUserData(session.user.id);
      } else {
        setUserProfile(null);
        setUserCardsMap(new Map());
        setUserOwnedCardIds(new Set());
        setUserPacks({ pack_1: 0, pack_3: 0, pack_5: 0, pack_golden: 0 });
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  // Live real-time sync for user cards and packs
  useEffect(() => {
    if (!userProfile?.id) return;

    const userChannel = supabaseAuth
      .channel(`user_data_${userProfile.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_cards',
          filter: `user_id=eq.${userProfile.id}`,
        },
        () => {
          fetchUserCards(userProfile.id).then((cardMap) => {
            setUserCardsMap(cardMap);
            setUserOwnedCardIds(new Set(cardMap.keys()));
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_packs',
          filter: `user_id=eq.${userProfile.id}`,
        },
        () => {
          fetchUserPacks(userProfile.id).then((packs) => {
            setUserPacks(packs);
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${userProfile.id}`,
        },
        () => {
          getUserProfile(userProfile.id).then((prof) => {
            if (prof) setUserProfile(prof);
          });
        }
      )
      .subscribe();

    return () => {
      supabaseAuth.removeChannel(userChannel);
    };
  }, [userProfile?.id]);

  // Load from Supabase on mount & listen for real-time card updates from Builder
  useEffect(() => {
    loadCardsFromSupabase();

    const channel = supabase
      .channel('visor_cards_realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'cards' },
        (payload) => {
          if (payload.eventType === 'UPDATE' || payload.eventType === 'INSERT') {
            const updatedCard = rowToCard(payload.new as any);
            setCards((prev) => {
              const existingIdx = prev.findIndex((c) => c.id === updatedCard.id);
              let next: CardData[];
              if (existingIdx >= 0) {
                next = [...prev];
                next[existingIdx] = updatedCard;
              } else {
                next = [...prev, updatedCard];
              }
              saveCardsToIndexedDb(next);
              return next;
            });
          } else if (payload.eventType === 'DELETE') {
            setCards((prev) => {
              const next = prev.filter((c) => c.id !== payload.old.id);
              saveCardsToIndexedDb(next);
              return next;
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Handlers for Twitch login and logout
  const handleLoginTwitch = async () => {
    try {
      setIsLoggingIn(true);
      await signInWithTwitch();
    } catch (err) {
      console.error('Login error:', err);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await signOutUser();
    setUserProfile(null);
    setUserOwnedCardIds(new Set());
    setUserPacks({ pack_1: 0, pack_3: 0, pack_5: 0, pack_golden: 0 });
  };

  // Open User Pack Handler (deducts pack from Supabase and adds cards to user_cards)
  const handleOpenUserPack = async (
    packType: 'pack_1' | 'pack_3' | 'pack_5' | 'pack_golden',
    pulledCards: CardData[]
  ): Promise<boolean> => {
    if (!userProfile?.id) return false;

    // 1. Immediate optimistic UI update (0ms delay)
    setUserPacks((prev) => ({
      ...prev,
      [packType]: Math.max(0, prev[packType] - 1),
    }));

    const hasGoldenEpic = pulledCards.some((c) => c.rarity === 'golden_epic');

    // Si sacó la Dorada Épica, recolectar automáticamente todas las cartas del álbum (001 a 140) + la dorada
    let cardIdsToUnlock = pulledCards.map((c) => c.id);
    if (hasGoldenEpic) {
      const albumCards = cards.filter((c) => {
        const num = parseInt(c.cardNumber, 10);
        return (!isNaN(num) && num >= 1 && num <= 140) || c.rarity === 'golden_epic';
      });
      cardIdsToUnlock = Array.from(new Set([...cardIdsToUnlock, ...albumCards.map((c) => c.id)]));
    }

    setUserOwnedCardIds((prev) => {
      const next = new Set(prev);
      cardIdsToUnlock.forEach((id) => next.add(id));
      return next;
    });

    setUserCardsMap((prev) => {
      const next = new Map(prev);
      cardIdsToUnlock.forEach((id) => {
        next.set(id, (next.get(id) || 0) + 1);
      });
      return next;
    });

    // 2. Concurrently persist deduction and new cards in Supabase
    try {
      if (hasGoldenEpic) {
        await Promise.all([
          deductUserPack(userProfile.id, packType),
          unlockFullAlbumForUser(userProfile.id, cardIdsToUnlock),
        ]);
      } else {
        await Promise.all([
          deductUserPack(userProfile.id, packType),
          addCardsToUserCollection(userProfile.id, cardIdsToUnlock, packType),
        ]);
      }
      return true;
    } catch (err) {
      console.error('Error persisting pack opening:', err);
      return false;
    }
  };

  // Callback cuando se revela una Carta Dorada Épica en el sobre
  const handleGoldenEpicRevealed = (card: CardData) => {
    // Desbloquear inmediatamente todas las cartas del álbum 001 a 140 en el estado local
    const albumCards = cards.filter((c) => {
      const num = parseInt(c.cardNumber, 10);
      return (!isNaN(num) && num >= 1 && num <= 140) || c.rarity === 'golden_epic';
    });
    const albumCardIds = albumCards.map((c) => c.id);

    setUserOwnedCardIds((prev) => {
      const next = new Set(prev);
      albumCardIds.forEach((id) => next.add(id));
      return next;
    });

    setUserCardsMap((prev) => {
      const next = new Map(prev);
      albumCardIds.forEach((id) => {
        if (!next.has(id)) next.set(id, 1);
      });
      return next;
    });

    // Si el usuario está conectado a Supabase, asegurar persistencia inmediata
    if (userProfile?.id) {
      unlockFullAlbumForUser(userProfile.id, albumCardIds).catch((err) => {
        console.warn('Error en segundo plano desbloqueando álbum en Supabase:', err);
      });
    }

    // Mostrar el modal temático dorado de felicitaciones
    setGoldenUnlockedCard(card);
  };

  useEffect(() => {
    try {
      localStorage.removeItem('tokkii_tcg_cards');
      localStorage.removeItem('tokkii_cached_cards_v1');
      localStorage.removeItem('tokkii_cached_cards_v1_time');
    } catch {}
  }, []);

type TabType = 'home' | 'binder' | 'showcase' | 'pack' | 'daily' | 'policies';

const TAB_ROUTES: Record<TabType, string> = {
  home: '/Home',
  binder: '/AlbumTCG',
  showcase: '/Showcase',
  pack: '/AbrirSobre',
  daily: '/TokkiiPass',
  policies: '/Politicas',
};

const pathToTab = (pathname: string, hash: string): TabType => {
  const cleanPath = (pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase();
  const lastSegment = cleanPath.split('/').filter(Boolean).pop() || '';
  const cleanHash = (hash || '').replace(/^#+/, '').toLowerCase();
  const searchParams = new URLSearchParams(window.location.search);
  const tabParam = (searchParams.get('tab') || '').toLowerCase();

  const matchCandidate = (val: string): TabType | null => {
    if (!val) return null;
    if (['albumtcg', 'album-tcg', 'album_tcg', 'album', 'binder'].includes(val)) {
      return 'binder';
    }
    if (['showcase', 'showcaserarezas', 'showcase-rarezas', 'rarezas'].includes(val)) {
      return 'showcase';
    }
    if (['abrirsobre', 'abrir-sobre', 'pack', 'packs', 'sobres'].includes(val)) {
      return 'pack';
    }
    if (['tokkiipass', 'tokkii-pass', 'pass', 'logindiario', 'login-diario', 'daily', 'diario', 'ruleta'].includes(val)) {
      return 'daily';
    }
    if (['politicas', 'normas', 'politicasynormas', 'policies', 'rules', 'reglas'].includes(val)) {
      return 'policies';
    }
    if (['home', 'inicio'].includes(val)) {
      return 'home';
    }
    return null;
  };

  // 1. Check last path segment or clean path
  const fromSegment = matchCandidate(lastSegment) || matchCandidate(cleanPath);
  if (fromSegment) return fromSegment;

  // 2. Check query parameter ?tab=
  const fromQuery = matchCandidate(tabParam);
  if (fromQuery) return fromQuery;

  // 3. Check hash legacy fallback (e.g. #binder, #tokkiipass, #politicas)
  const fromHash = matchCandidate(cleanHash);
  if (fromHash) return fromHash;

  // 4. Check localStorage fallback (prevents reload from kicking user back to home)
  try {
    const saved = localStorage.getItem('tokkii_tcg_active_tab') as TabType;
    if (saved && ['home', 'binder', 'showcase', 'pack', 'daily', 'policies'].includes(saved)) {
      return saved;
    }
  } catch {}

  return 'home';
};

const getInitialTab = (): TabType => {
  try {
    return pathToTab(window.location.pathname, window.location.hash);
  } catch {
    return 'home';
  }
};

  const [activeTab, setActiveTab] = useState<TabType>(getInitialTab);
  const [inspectingCard, setInspectingCard] = useState<CardData | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<CardData | null>(null);

  // Sync tab changes with clean URL pathname (without #) and localStorage
  const handleTabChange = (tab: TabType) => {
    setActiveTab(tab);
    try {
      localStorage.setItem('tokkii_tcg_active_tab', tab);
    } catch {}
    const targetPath = TAB_ROUTES[tab] || '/Home';
    if (window.location.pathname !== targetPath || window.location.hash) {
      window.history.pushState({ tab }, '', targetPath);
    }
  };

  // Listen to browser forward/back buttons (popstate)
  useEffect(() => {
    const onPopState = () => {
      const tab = pathToTab(window.location.pathname, window.location.hash);
      setActiveTab(tab);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Ensure URL is clean on mount and synchronized with activeTab & localStorage
  useEffect(() => {
    try {
      localStorage.setItem('tokkii_tcg_active_tab', activeTab);
    } catch {}
    const targetPath = TAB_ROUTES[activeTab] || '/Home';
    if (window.location.pathname !== targetPath || window.location.hash) {
      window.history.replaceState({ tab: activeTab }, '', targetPath);
    }
  }, [activeTab]);

  const [soundOn, setSoundOn] = useState(true);

  const toggleSound = () => {
    const newState = !soundOn;
    setSoundOn(newState);
    setSoundEnabled(newState);
  };

  const handleSaveCard = (savedCard: CardData) => {
    setCards((prev) => {
      const index = prev.findIndex((c) => c.id === savedCard.id);
      if (index >= 0) {
        const updated = [...prev];
        updated[index] = savedCard;
        return updated;
      }
      return [savedCard, ...prev];
    });

    if (inspectingCard && inspectingCard.id === savedCard.id) {
      setInspectingCard(savedCard);
    }
  };

  const handleOpenCreateModal = () => {
    setEditingCard(null);
    setIsEditorOpen(true);
  };

  return (
    <div className={`min-h-screen bg-[#31213D] text-[#F9F1F9] flex flex-col selection:bg-[#F50B8C] selection:text-white relative overflow-x-hidden ${
      activeTab === 'home' ? 'h-screen max-h-screen overflow-y-hidden' : ''
    }`}>
      {/* Background Sparkles & Twinkling Stars across all views */}
      <SparkleStarsBackground />
      <ChristmasOverlay />

      {/* Top Navbar */}
      <Navbar
        activeTab={activeTab}
        onTabChange={handleTabChange}
        onOpenCreateModal={handleOpenCreateModal}
        soundEnabled={soundOn}
        onToggleSound={toggleSound}
        cardCount={cards.length}
        userProfile={userProfile}
        userPacks={userPacks}
        onLoginTwitch={handleLoginTwitch}
        onLogout={handleLogout}
        isLoggingIn={isLoggingIn}
        onOpenRedeemModal={() => setIsRedeemModalOpen(true)}
      />

      {/* Main Content Area */}
      <main className={`flex-1 max-w-[1750px] w-full mx-auto px-2 sm:px-4 flex flex-col justify-center relative z-10 ${
        activeTab === 'home'
          ? 'py-0 overflow-hidden'
          : 'py-0.5 sm:py-1 pb-18 md:pb-2'
      }`}>
        {/* VIEW 0: HOME / HERO GREETING */}
        {activeTab === 'home' && (
          <div className="animate-in fade-in duration-300 w-full flex items-center justify-center flex-1">
            <Home
              cardCount={cards.length}
              goldenCard={cards.find((c) => c.rarity === 'golden_epic')}
              onNavigateToPacks={() => handleTabChange('pack')}
              onNavigateToBinder={() => handleTabChange('binder')}
            />
          </div>
        )}

        {/* VIEW 1: BINDER / 3D REAL BOOK ALBUM */}
        {activeTab === 'binder' && (
          <div className="animate-in fade-in duration-300 w-full">
            <CardBook
              cards={cards}
              onInspectCard={(card) => setInspectingCard(card)}
              userOwnedCardIds={userOwnedCardIds}
              isLoggedIn={!!userProfile}
              onOpenDuplicateModal={() => setIsDuplicateModalOpen(true)}
              duplicatesCount={duplicatesSummary.totalExchangeable}
            />
          </div>
        )}

        {/* VIEW 2: RARITY SHOWCASE SLIDER */}
        {activeTab === 'showcase' && (
          <div className="animate-in fade-in duration-300 py-1 w-full flex items-center justify-center flex-1">
            <RarityShowcaseSlider cards={cards} />
          </div>
        )}

        {/* VIEW 3: BOOSTER PACK OPENER */}
        {activeTab === 'pack' && (
          <div className="py-2 w-full flex-1 flex items-center justify-center animate-in fade-in duration-300">
            <PackOpener
              cards={cards}
              onInspectCard={setInspectingCard}
              userProfile={userProfile}
              userPacks={userPacks}
              userOwnedCardIds={userOwnedCardIds}
              onOpenUserPack={handleOpenUserPack}
              onLoginTwitch={handleLoginTwitch}
              onOpenRedeemModal={() => setIsRedeemModalOpen(true)}
              onGoldenEpicRevealed={handleGoldenEpicRevealed}
            />
          </div>
        )}

        {/* VIEW 4: DAILY LOGIN CALENDAR & ROULETTE */}
        {activeTab === 'daily' && (
          <div className="py-2 w-full flex-1 flex items-center justify-center animate-in fade-in duration-300">
            <DailyLoginView
              userProfile={userProfile}
              onLoginTwitch={handleLoginTwitch}
              onSuccessClaimPack={() => {
                if (userProfile?.id) {
                  loadUserData(userProfile.id);
                }
              }}
              onNavigateToPacks={() => handleTabChange('pack')}
            />
          </div>
        )}

        {/* VIEW 5: POLICIES & NORMATIVE RULES */}
        {activeTab === 'policies' && (
          <div className="py-2 w-full flex-1 animate-in fade-in duration-300">
            <PoliciesView />
          </div>
        )}
      </main>

      {/* FOOTER */}
      <footer className="w-full border-t border-[#610F4E]/80 bg-[#290A30]/90 py-1.5 mt-0 relative z-10">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-1 text-[11px] text-[#B894B3]">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-[#F50B8C] animate-ping" />
            <span className="text-[#F9F1F9]/90 font-medium">Visor TCG • Álbum Coleccionista de 144 Cartas</span>
          </div>
          <div className="font-mono text-[10px] text-[#B894B3]/90">
            © 2026 EvilTokkii TCG • Cartas e ilustraciones protegidas por derechos de autor (Copyright). Todos los derechos reservados.
          </div>
        </div>
      </footer>

      {/* MODALS */}
      {inspectingCard && (
        <CardInspector
          card={inspectingCard}
          onClose={() => setInspectingCard(null)}
        />
      )}

      {/* Duplicate Cards Exchange Modal */}
      <DuplicateExchangeModal
        isOpen={isDuplicateModalOpen}
        onClose={() => setIsDuplicateModalOpen(false)}
        userId={userProfile?.id || ''}
        userCardsMap={userCardsMap}
        cards={cards}
        onExchangeSuccess={() => {
          if (userProfile?.id) {
            loadUserData(userProfile.id);
          }
        }}
      />

      {/* Redeem Gift Code Modal */}
      <RedeemCodeModal
        isOpen={isRedeemModalOpen}
        onClose={() => setIsRedeemModalOpen(false)}
        userProfile={userProfile}
        onLoginTwitch={handleLoginTwitch}
        onSuccessRedeem={(packType, qty) => {
          setUserPacks((prev) => ({
            ...prev,
            [packType]: (prev[packType] || 0) + qty,
          }));
          if (userProfile?.id) {
            loadUserData(userProfile.id);
          }
        }}
        onNavigateToPacks={() => handleTabChange('pack')}
      />

      <CardEditorModal
        card={editingCard}
        isOpen={isEditorOpen}
        onClose={() => {
          setIsEditorOpen(false);
          setEditingCard(null);
        }}
        onSave={handleSaveCard}
      />

      {/* Modal Dorado de Desbloqueo Supremo del Álbum Completo */}
      {goldenUnlockedCard && (
        <GoldenAlbumUnlockModal
          isOpen={!!goldenUnlockedCard}
          onClose={() => setGoldenUnlockedCard(null)}
          card={goldenUnlockedCard}
          userName={userProfile?.display_name || userProfile?.username || 'Coleccionista'}
          editionName={goldenUnlockedCard.tags?.includes('Sombra') || goldenUnlockedCard.tags?.includes('EvilTokkii') ? 'Edición Sombra' : 'Edición Génesis'}
          totalUnlockedCount={140}
          onGoToBinder={() => {
            setGoldenUnlockedCard(null);
            handleTabChange('binder');
          }}
        />
      )}
    </div>
  );
}

export default App;
