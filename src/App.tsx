import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { onAuthStateChanged } from 'firebase/auth';
import { Loader2, Sparkles } from 'lucide-react';
import { auth } from './lib/firebase';
import { useVaultStore } from './store/useVaultStore';
import { AuthGate } from './components/AuthGate';
import { Layout } from './components/Layout';
import { HomePage } from './pages/HomePage';
import { CollectionPage } from './pages/CollectionPage';
import { DecksPage } from './pages/DecksPage';
import { DeckDetailPage } from './pages/DeckDetailPage';
import { SearchPage } from './pages/SearchPage';
import { WishlistPage } from './pages/WishlistPage';
import { CompanionPage } from './pages/CompanionPage';
import { StatsPage } from './pages/StatsPage';
import { ImportExportPage } from './pages/ImportExportPage';
import { PublicDeckSharePage } from './pages/PublicDeckSharePage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
});

const ProtectedShell: React.FC = () => {
  const authReady = useVaultStore((s) => s.authReady);
  const user = useVaultStore((s) => s.user);
  const isDemo = useVaultStore((s) => s.isDemo);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0a0b10] flex flex-col items-center justify-center gap-3 text-slate-300">
        <div className="w-12 h-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
          <Sparkles className="w-6 h-6 text-indigo-300" />
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          Inizializzazione Arcane Vault 2.0...
        </div>
      </div>
    );
  }

  if (!user && !isDemo) {
    return <AuthGate />;
  }

  return <Layout />;
};

export const App: React.FC = () => {
  const setAuthUser = useVaultStore((s) => s.setAuthUser);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setAuthUser(u);
    });
    return () => unsub();
  }, [setAuthUser]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          {/* Public shared deck route (no login required) */}
          <Route path="/share/:shareId" element={<PublicDeckSharePage />} />

          {/* Authenticated / Demo App */}
          <Route element={<ProtectedShell />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/collection" element={<CollectionPage />} />
            <Route path="/decks" element={<DecksPage />} />
            <Route path="/decks/:deckId" element={<DeckDetailPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/wishlist" element={<WishlistPage />} />
            <Route path="/companion" element={<CompanionPage />} />
            <Route path="/stats" element={<StatsPage />} />
            <Route path="/import-export" element={<ImportExportPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
};

export default App;
