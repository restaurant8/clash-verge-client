import { useTheme } from '@mui/material'
import { memo, useId } from 'react'

// Keep the mountains anchored to the lower corners as the dashboard resizes.
export const Landscape = memo(function Landscape() {
  const id = useId()
  const night = useTheme().palette.mode === 'dark'
  const sky = night
    ? ['#10213c', '#1b3657', '#496785']
    : ['#c6e4ff', '#e5f4ff', '#fff2d9']
  const ridge = night
    ? ['#42618b', '#344f79', '#294970', '#203e64', '#162f51', '#0c2442']
    : ['#b5d9f8', '#8bbce9', '#6ba6dc', '#488aca', '#316eb0', '#224f89']
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="100%"
      height="100%"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
    >
      <defs>
        <linearGradient id={id + 'sky'} x2="0" y2="1">
          {sky.map((color, i) => (
            <stop key={color} offset={i / 2} stopColor={color} />
          ))}
        </linearGradient>
        <linearGradient id={id + 'mist'} x2="0" y2="1">
          <stop stopColor={sky[1]} stopOpacity="0" />
          <stop offset="1" stopColor={sky[1]} stopOpacity=".84" />
        </linearGradient>
        <path
          id={id + 'pine'}
          d="M0 0l-4 12 2-1-4 9 3-1-5 10 6-1v5h4v-5l6 1-5-10 3 1-4-9 2 1Z"
        />
      </defs>
      <rect width="100%" height="100%" fill={'url(#' + id + 'sky)'} />
      <svg x="81%" y="24%" width="1" height="1" overflow="visible">
        <g transform="translate(-616 -77)" fill={night ? '#ecf5ff' : '#fff8dd'}>
          <circle cx="616" cy="77" r="47" opacity=".15" />
          <circle cx="616" cy="77" r="34" opacity=".35" />
          <circle cx="616" cy="77" r="24" />
          {night && <circle cx="625" cy="69" r="21" fill={sky[0]} />}
        </g>
      </svg>
      <svg
        viewBox="0 0 760 320"
        preserveAspectRatio="none"
        width="100%"
        height="100%"
      >
        {night ? (
          <path
            stroke="#e0fff9"
            strokeWidth="2.8"
            strokeLinecap="round"
            opacity=".6"
            d="M53 37h.1M108 72h.1M163 31h.1M209 91h.1M557 66h.1M670 43h.1M718 109h.1M473 26h.1M525 146h.1"
          />
        ) : (
          <g fill="white" opacity=".75">
            <path d="M-20 95h174c-8-6-17-8-30-8-15-24-47-27-63-8-8-3-20 0-24 7-28-1-46 3-57 9Z" />
            <path d="M527 106h151c-8-4-19-6-32-6-12-16-33-16-46-8-22-8-38 0-42 7-12 0-21 2-31 7Z" />
            <path d="M120 126h97c-20-4-28-2-38-8-12-8-30-6-36 2Z" />
          </g>
        )}
        <g
          fill="none"
          stroke={night ? '#b9d7fb' : '#628fb8'}
          strokeLinecap="round"
          strokeWidth="1.8"
        >
          <path d="M183 59q7-1 11 4 4-8 13-9M158 77q5-1 8 3 3-6 9-6M211 82q4-1 7 3 3-6 9-7" />
        </g>
        <path
          fill={ridge[0]}
          d="M0 201l65-37 67 39 64-44 15 7 15-11 62 52 29-13 59 49 77-37 18 6 51-39 27 23 45-35 91 59 75-34v134H0Z"
        />
        <path
          fill={ridge[1]}
          d="M0 175l42-31 20 14 49-49 74 74 15-7 57 49 71 43 132-11 124-87 18 6 65-61 23 23 19-9 51 48v143H0Z"
        />
        <path
          fill={ridge[2]}
          d="M0 175l42-31-4 25 24-11 49-49-15 41 11-2-72 75-35 4ZM760 177l-51-48 4 32-23-23-23-23 10 42-15-4 30 55 68 8Z"
        />
        <path
          fill={night ? '#779ac2' : '#f8fcff'}
          d="M80 140l31-31 41 41-26-14-9 6-10-12-12 14 1-7ZM624 155l43-40 23 23 19-9 18 17-18-7-5 8-22-7 1 12-17-15-9 7-4-5Z"
        />
        <path fill={'url(#' + id + 'mist)'} d="M0 156h760v164H0Z" />
        <path
          fill={ridge[2]}
          d="M0 185Q45 163 103 195T220 245Q338 258 380 283Q480 257 520 247T655 204Q712 191 760 158V320H0Z"
        />
        <path
          fill={ridge[3]}
          d="M0 196Q71 212 110 236T232 272Q309 278 379 316L561 262Q623 246 657 224T760 206V320H0Z"
        />
        <path
          fill={ridge[4]}
          d="M0 223Q85 244 143 270T271 297L364 320H0ZM760 213Q683 235 645 260T491 301L410 320H760Z"
        />
        <g fill={ridge[5]}>
          <path d="M0 252Q93 277 125 297T225 320H0ZM760 241Q714 262 687 273T624 299L527 320H760Z" />
          {[0, 1].map((side) => (
            <g
              key={side}
              transform={side ? 'translate(760 -4) scale(-1 1)' : ''}
            >
              {[
                1.9, 1.25, 1.65, 0.96, 1.2, 0.75, 0.55, 0.86, 0.52, 0.38, 0.57,
                0.29,
              ].map((size, i) => (
                <use
                  key={size}
                  href={'#' + id + 'pine'}
                  transform={`translate(${i * 13 + 4} ${258 + i * 4.2 - size * 30}) scale(${size})`}
                />
              ))}
            </g>
          ))}
        </g>
      </svg>
    </svg>
  )
})
