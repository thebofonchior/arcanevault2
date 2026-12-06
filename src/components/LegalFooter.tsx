import React from 'react';
import { Link } from 'react-router-dom';
import { Shield } from 'lucide-react';

interface LegalFooterProps {
  compact?: boolean;
  onOpenPrivacySettings?: () => void;
}

export const LegalFooter: React.FC<LegalFooterProps> = ({
  compact = false,
  onOpenPrivacySettings,
}) => {
  return (
    <footer
      className={`no-print border-t border-slate-800/70 text-[11px] text-slate-400 ${
        compact
          ? 'mt-5 pt-4 space-y-2.5 text-center'
          : 'mt-8 py-5 px-3 sm:px-5 max-w-[1440px] w-full mx-auto max-lg:mb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] space-y-3'
      }`}
    >
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-1.5 ${
          compact ? 'justify-center' : 'justify-between'
        }`}
      >
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <Link to="/privacy" className="text-slate-300 hover:text-indigo-300 transition underline-offset-2 hover:underline">
            Privacy Policy
          </Link>
          <Link to="/terms" className="text-slate-300 hover:text-indigo-300 transition underline-offset-2 hover:underline">
            Termini di Servizio
          </Link>
          <Link to="/legal" className="text-slate-300 hover:text-indigo-300 transition underline-offset-2 hover:underline">
            Note Legali &amp; Fan Content
          </Link>
          {onOpenPrivacySettings && (
            <button
              type="button"
              onClick={onOpenPrivacySettings}
              className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 transition cursor-pointer"
            >
              <Shield className="w-3 h-3" />
              Account &amp; Privacy
            </button>
          )}
        </div>

        {!compact && (
          <div className="text-[10px] text-slate-500">
            Dati carte e prezzi indicativi tramite{' '}
            <a
              href="https://scryfall.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-slate-400 hover:text-indigo-300 underline"
            >
              Scryfall
            </a>{' '}
            e{' '}
            <a
              href="https://commanderspellbook.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-slate-400 hover:text-indigo-300 underline"
            >
              Commander Spellbook
            </a>
            .
          </div>
        )}
      </div>

      <p className="text-[10px] text-slate-500 leading-relaxed">
        Arcane Vault 2.0 è un contenuto fan non ufficiale consentito dalla Fan Content Policy di Wizards of the Coast. Non approvato né sponsorizzato da Wizards. Parti dei materiali utilizzati sono proprietà di Wizards of the Coast. ©Wizards of the Coast LLC. I prezzi mostrati provengono da fonti terze e sono puramente indicativi.
      </p>
    </footer>
  );
};
