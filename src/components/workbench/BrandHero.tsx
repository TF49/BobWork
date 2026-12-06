import React from "react";
import bobApiLogo from "@/assets/bob-api-logo.png";
import { cn } from "@/lib/utils";

interface BrandHeroProps {
  className?: string;
}

/** 首页左上的品牌区：静态 Bob API logo，不放动画。 */
export const BrandHero: React.FC<BrandHeroProps> = ({ className = "" }) => (
  <div className={cn("relative flex flex-col items-start select-none w-full", className)}>
    <div className="relative w-full h-[215px] sm:h-[235px] xl:h-[255px] [@media(max-height:640px)]:h-[150px] flex items-center justify-center">
      <div
        className="absolute inset-0 pointer-events-none flex items-center justify-center"
        aria-hidden="true"
      >
        <div className="w-[70%] h-[70%] rounded-full bg-gradient-to-tr from-blue-500/12 via-indigo-500/8 to-cyan-400/12 dark:from-sky-500/16 dark:via-indigo-600/14 dark:to-cyan-400/12 blur-3xl" />
      </div>
      <div className="relative z-10 h-[78%] aspect-square rounded-[28%] bg-white shadow-[0_12px_40px_-12px_rgba(37,99,235,0.35)] ring-1 ring-slate-200/70 dark:ring-white/10 overflow-hidden flex items-center justify-center">
        <img
          src={bobApiLogo}
          alt="Bob API"
          draggable={false}
          className="w-[86%] h-[86%] object-contain"
        />
      </div>
    </div>

    <div className="flex items-center gap-2 pt-1 z-20">
      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-50 dark:bg-sky-500/10 border border-sky-200/60 dark:border-sky-400/20 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
        <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
        <span>AI Helper 已就绪</span>
      </div>
      <span className="text-[10px] text-slate-400 dark:text-slate-500 truncate">· Bob API</span>
    </div>
  </div>
);
