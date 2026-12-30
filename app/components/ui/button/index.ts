import type { VariantProps } from 'class-variance-authority'
import { cva } from 'class-variance-authority'

export { default as Button } from './Button.vue'

export const buttonVariants = cva(
  'focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-md border border-transparent bg-clip-padding text-xs/relaxed font-medium focus-visible:ring-2 aria-invalid:ring-2 active:not-aria-[haspopup]:not-aria-disabled:translate-y-px [&_svg:not([class*=size-])]:size-4 group/button inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-all outline-none select-none disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground not-aria-disabled:hover:bg-primary/80',
        outline: 'border-border dark:bg-input/30 not-aria-disabled:hover:bg-input/50 not-aria-disabled:hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground',
        secondary: 'bg-secondary text-secondary-foreground not-aria-disabled:hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
        ghost: 'not-aria-disabled:hover:bg-muted not-aria-disabled:hover:text-foreground dark:not-aria-disabled:hover:bg-muted/50 aria-expanded:bg-muted aria-expanded:text-foreground',
        destructive: 'bg-destructive/10 not-aria-disabled:hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/20 text-destructive focus-visible:border-destructive/40 dark:not-aria-disabled:hover:bg-destructive/30',
        go: 'bg-success text-card not-aria-disabled:hover:bg-success/85',
        link: 'text-primary underline-offset-4 not-aria-disabled:hover:underline',
      },
      size: {
        'default': 'h-7 gap-1 px-2 text-xs/relaxed pointer-coarse:h-11 pointer-coarse:gap-2 pointer-coarse:px-4 pointer-coarse:text-sm has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*=size-])]:size-3.5',
        'xs': 'h-5 gap-1 rounded-sm px-2 text-[0.625rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*=size-])]:size-2.5',
        'sm': 'h-6 gap-1 px-2 text-xs/relaxed pointer-coarse:h-9 pointer-coarse:px-3 pointer-coarse:text-sm has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*=size-])]:size-3',
        'lg': 'h-8 gap-1 px-2.5 text-xs/relaxed pointer-coarse:h-12 pointer-coarse:px-5 pointer-coarse:text-base has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*=size-])]:size-4',
        // the reservation book: large for everybody, it is used standing and in a hurry
        'touch': 'h-12 gap-2 rounded-lg px-4 text-base font-semibold [&_svg:not([class*=size-])]:size-5',
        'touch-sm': 'h-11 gap-1.5 rounded-lg px-3 text-sm font-semibold [&_svg:not([class*=size-])]:size-4.5',
        'touch-icon': 'size-11 rounded-lg [&_svg:not([class*=size-])]:size-5',
        'icon': 'size-7 [&_svg:not([class*=size-])]:size-3.5 pointer-coarse:size-11 pointer-coarse:[&_svg:not([class*=size-])]:size-5',
        'icon-xs': 'size-5 rounded-sm [&_svg:not([class*=size-])]:size-2.5',
        'icon-sm': 'size-6 [&_svg:not([class*=size-])]:size-3 pointer-coarse:size-9',
        'icon-lg': 'size-8 [&_svg:not([class*=size-])]:size-4 pointer-coarse:size-12',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)
export type ButtonVariants = VariantProps<typeof buttonVariants>
