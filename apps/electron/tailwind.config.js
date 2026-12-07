/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    './src/renderer/**/*.{js,ts,jsx,tsx}',
  ],
  // 旧界面已不可达；保留它们曾使 Tailwind 输出的 utility。
  // 动态预览与用户内容也可能引用这些样式；清理只减源码，不改变发布 CSS。
  safelist: [
    "inset-3", "inset-x-1", "-right-0.5", "-top-2.5", "bottom-3", "top-3", "z-20", "z-[35]",
    "-mx-2", "-mb-2", "size-px", "max-h-[300px]", "min-h-11", "min-h-[560px]", "w-1/3", "w-14",
    "w-80", "w-[300%]", "w-[320px]", "w-[380px]", "w-[min(30rem,calc(100%-1.5rem))]",
    "w-[min(380px,calc(100vw-2rem))]", "min-w-32", "min-w-44", "max-w-44",
    "max-w-[calc(100vw-2rem)]", "rotate-0", "snap-start", "gap-y-1", "border-l-[3px]",
    "border-t-[0.5px]", "border-info", "border-info/70", "border-primary-foreground/50",
    "border-primary/70", "border-success", "border-warning/60", "bg-accent/70",
    "bg-foreground/[0.02]", "bg-info/20", "bg-primary/90", "bg-warning/20", "bg-warning/50",
    "pr-14", "text-primary-foreground/75", "text-tooltip-muted", "accent-primary",
    "shadow-[0_12px_32px_hsl(var(--shadow-ink))]", "transition-[filter,opacity]",
    "placeholder:text-muted-foreground/65", "before:absolute", "before:-left-2", "before:top-0",
    "before:h-full", "before:w-2", "before:content-['']", "focus-within:bg-muted/55",
    "hover:bg-muted/55", "hover:bg-primary", "hover:brightness-95",
    "data-[disabled=true]:pointer-events-none", "data-[state=closed]:pointer-events-none",
    "data-[selected=true]:bg-accent", "data-[selected=true]:text-accent-foreground",
    "data-[disabled=true]:opacity-50", "data-[state=closed]:slide-out-to-top-2",
    "data-[state=open]:slide-in-from-top-2", "dark:bg-warning/20", "sm:p-2.5", "sm:px-6",
    "[&_[cmdk-group-heading]]:px-2", "[&_[cmdk-group-heading]]:py-1.5",
    "[&_[cmdk-group-heading]]:text-xs", "[&_[cmdk-group-heading]]:font-medium",
    "[&_[cmdk-group-heading]]:text-muted-foreground",
    "[&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0", "[&_[cmdk-group]]:px-2",
    "[&_[cmdk-input-wrapper]_svg]:h-5", "[&_[cmdk-input-wrapper]_svg]:w-5", "[&_[cmdk-input]]:h-12",
    "[&_[cmdk-item]]:px-2", "[&_[cmdk-item]]:py-3", "[&_[cmdk-item]_svg]:h-5",
    "[&_[cmdk-item]_svg]:w-5",
  ],
  theme: {
    extend: {
      colors: {
        surface: {
          0: 'hsl(var(--surface-0) / <alpha-value>)',
          1: 'hsl(var(--surface-1) / <alpha-value>)',
          2: 'hsl(var(--surface-2) / <alpha-value>)',
          3: 'hsl(var(--surface-3) / <alpha-value>)',
        },
        border: 'rgb(from var(--color-border) r g b / calc(alpha * <alpha-value>))',
        input: 'rgb(from var(--color-border) r g b / calc(alpha * <alpha-value>))',
        ring: 'hsl(var(--ring) / <alpha-value>)',
        background: 'hsl(var(--background) / <alpha-value>)',
        foreground: 'hsl(var(--foreground) / <alpha-value>)',
        'tertiary-foreground': 'hsl(var(--tertiary-foreground) / <alpha-value>)',
        success: 'hsl(var(--success) / <alpha-value>)',
        warning: 'hsl(var(--warning) / <alpha-value>)',
        info: 'hsl(var(--info) / <alpha-value>)',
        overlay: 'hsl(var(--overlay) / <alpha-value>)',
        inverse: 'hsl(var(--inverse) / <alpha-value>)',
        'inverse-foreground': 'hsl(var(--inverse-foreground) / <alpha-value>)',
        primary: {
          DEFAULT: 'hsl(var(--primary) / <alpha-value>)',
          foreground: 'hsl(var(--primary-foreground) / <alpha-value>)',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary) / <alpha-value>)',
          foreground: 'hsl(var(--secondary-foreground) / <alpha-value>)',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted) / <alpha-value>)',
          foreground: 'hsl(var(--muted-foreground) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent) / <alpha-value>)',
          foreground: 'hsl(var(--accent-foreground) / <alpha-value>)',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive) / <alpha-value>)',
          foreground: 'hsl(var(--destructive-foreground) / <alpha-value>)',
        },
        card: {
          DEFAULT: 'hsl(var(--card) / <alpha-value>)',
          foreground: 'hsl(var(--card-foreground) / <alpha-value>)',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover) / <alpha-value>)',
          foreground: 'hsl(var(--popover-foreground) / <alpha-value>)',
        },
        dialog: {
          DEFAULT: 'hsl(var(--dialog) / <alpha-value>)',
          foreground: 'hsl(var(--dialog-foreground) / <alpha-value>)',
        },
        tooltip: {
          DEFAULT: 'hsl(var(--tooltip) / <alpha-value>)',
          foreground: 'hsl(var(--tooltip-foreground) / <alpha-value>)',
          muted: 'hsl(var(--tooltip-muted) / <alpha-value>)',
        },
        'content-area': 'hsl(var(--content-area) / <alpha-value>)',
      },
      // Typography 自带的冷灰也必须消费主题令牌；这里只改颜色。
      typography: {
        DEFAULT: {
          css: {
            '--tw-prose-body': 'hsl(var(--foreground))',
            '--tw-prose-headings': 'hsl(var(--foreground))',
            '--tw-prose-lead': 'hsl(var(--muted-foreground))',
            '--tw-prose-links': 'hsl(var(--primary))',
            '--tw-prose-bold': 'hsl(var(--foreground))',
            '--tw-prose-counters': 'hsl(var(--muted-foreground))',
            '--tw-prose-bullets': 'hsl(var(--tertiary-foreground))',
            '--tw-prose-hr': 'hsl(var(--border))',
            '--tw-prose-quotes': 'hsl(var(--muted-foreground))',
            '--tw-prose-quote-borders': 'hsl(var(--border))',
            '--tw-prose-captions': 'hsl(var(--muted-foreground))',
            '--tw-prose-kbd': 'hsl(var(--foreground))',
            '--tw-prose-code': 'hsl(var(--foreground))',
            '--tw-prose-pre-code': 'hsl(var(--foreground))',
            '--tw-prose-pre-bg': 'hsl(var(--muted))',
            '--tw-prose-th-borders': 'hsl(var(--border))',
            '--tw-prose-td-borders': 'hsl(var(--border))',
            '--tw-prose-kbd-shadows': 'var(--shadow-ink-rgb)',
            '--tw-prose-invert-body': 'hsl(var(--foreground))',
            '--tw-prose-invert-headings': 'hsl(var(--foreground))',
            '--tw-prose-invert-lead': 'hsl(var(--muted-foreground))',
            '--tw-prose-invert-links': 'hsl(var(--primary))',
            '--tw-prose-invert-bold': 'hsl(var(--foreground))',
            '--tw-prose-invert-counters': 'hsl(var(--muted-foreground))',
            '--tw-prose-invert-bullets': 'hsl(var(--tertiary-foreground))',
            '--tw-prose-invert-hr': 'hsl(var(--border))',
            '--tw-prose-invert-quotes': 'hsl(var(--muted-foreground))',
            '--tw-prose-invert-quote-borders': 'hsl(var(--border))',
            '--tw-prose-invert-captions': 'hsl(var(--muted-foreground))',
            '--tw-prose-invert-kbd': 'hsl(var(--foreground))',
            '--tw-prose-invert-code': 'hsl(var(--foreground))',
            '--tw-prose-invert-pre-code': 'hsl(var(--foreground))',
            '--tw-prose-invert-pre-bg': 'hsl(var(--muted))',
            '--tw-prose-invert-th-borders': 'hsl(var(--border))',
            '--tw-prose-invert-td-borders': 'hsl(var(--border))',
            '--tw-prose-invert-kbd-shadows': 'var(--shadow-ink-rgb)',
          },
        },
      },
      // 字体栈与正文参数由 typography.css 统一管理。
      fontFamily: {
        sans: ['var(--font-ui)'],
        serif: ['var(--font-body)'],
        mono: ['var(--font-mono)'],
      },
      // ===== 圆角：覆写 shadcn 标准三档，全部由 --radius 派生 =====
      // 改一处 --radius 即可整站统一调圆角节奏，无需 grep 替换 300+ 处 rounded-*
      borderRadius: {
        input: 'var(--radius-input)',
        message: 'var(--radius-message)',
        dialog: 'var(--radius-dialog)',
        control: 'var(--radius-control)',
        sm: 'calc(var(--radius) - 4px)',
        DEFAULT: 'calc(var(--radius) - 2px)',
        md: 'calc(var(--radius) - 2px)',
        lg: 'var(--radius)',
        xl: 'calc(var(--radius) + var(--radius-xl-extra, 2px))',
        '2xl': 'calc(var(--radius) + var(--radius-2xl-extra, 4px))',
      },
      // ===== 阴影：覆写 Tailwind 内置的 sm/md/lg/xl/DEFAULT =====
      // 现有 78 处 shadow-md / shadow-lg 等代码无需改动，自动吃多层柔阴影 + 主题自适应
      boxShadow: {
        xs: 'var(--shadow-xs)',
        sm: 'var(--shadow-sm)',
        DEFAULT: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
        lg: 'var(--shadow-lg)',
        xl: 'var(--shadow-xl)',
        '2xl': 'var(--shadow-xl)',
      },
      keyframes: {
        'slide-in-from-top': {
          from: { transform: 'translateY(-100%)' },
          to: { transform: 'translateY(0)' },
        },
        'slide-in-from-bottom': {
          from: { transform: 'translateY(100%)' },
          to: { transform: 'translateY(0)' },
        },
        'slide-out-to-right': {
          from: { transform: 'translateX(0)' },
          to: { transform: 'translateX(100%)' },
        },
        'preview-slide-out': {
          '0%': { opacity: '1', transform: 'translateX(0)' },
          '100%': { opacity: '0', transform: 'translateX(100%)' },
        },
      },
      animation: {
        'in': 'slide-in-from-top 0.3s ease-out',
        'out': 'slide-out-to-right 0.2s ease-in',
        'preview-slide-out': 'preview-slide-out 0.25s ease-out forwards',
      },
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
    require('tailwindcss-animate'),
  ],
}
