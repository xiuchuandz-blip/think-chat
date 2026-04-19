import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import inkLight from "@/assets/ink-light.png";
import inkDark from "@/assets/ink-dark.png";

type Theme = "light" | "dark";
type Background = "none" | "ink";

interface ThemeContextValue {
  theme: Theme;
  background: Background;
  setTheme: (t: Theme) => void;
  setBackground: (b: Background) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof window === "undefined") return "dark";
    return (localStorage.getItem("theme") as Theme) || "dark";
  });
  const [background, setBackgroundState] = useState<Background>(() => {
    if (typeof window === "undefined") return "ink";
    return (localStorage.getItem("background") as Background) || "ink";
  });

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    localStorage.setItem("theme", theme);
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    if (background === "ink") {
      const img = theme === "dark" ? inkDark : inkLight;
      root.style.setProperty("--ink-bg-image", `url(${img})`);
      root.style.setProperty("--ink-bg-opacity", theme === "dark" ? "0.18" : "0.35");
    } else {
      root.style.setProperty("--ink-bg-image", "none");
      root.style.setProperty("--ink-bg-opacity", "0");
    }
    localStorage.setItem("background", background);
  }, [background, theme]);

  const setTheme = (t: Theme) => setThemeState(t);
  const setBackground = (b: Background) => setBackgroundState(b);
  const toggleTheme = () => setThemeState((t) => (t === "dark" ? "light" : "dark"));

  return (
    <ThemeContext.Provider value={{ theme, background, setTheme, setBackground, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
