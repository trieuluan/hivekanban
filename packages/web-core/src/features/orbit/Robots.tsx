// Static SVG artwork from Orbit A+ actors.js.
const effects = (
  <>
    <g className="bot-fx-typing">
      <rect
        x="38"
        y="29"
        width="12"
        height="8"
        rx="1.8"
        fill="#0d1b26"
        stroke="#38bdf8"
      />
      <path d="M40 32h8M40 35h5" stroke="#6ff2c2" strokeWidth="1.3" />
    </g>
    <g className="bot-fx-alert">
      <circle cx="42" cy="14" r="6.5" fill="#fb7185" stroke="#141414" />
      <path
        d="M42 11V14.5M42 17H42.01"
        stroke="#141414"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </g>
    <path
      className="bot-fx-idle"
      d="M40 16Q42 13 40 10M44 15Q46 12 44 9"
      stroke="#ffb454"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    <g className="bot-fx-wait">
      <circle cx="42" cy="14" r="6" fill="#15171d" stroke="#ffb454" />
      <path d="M42 10v4l3 2" stroke="#ffb454" strokeWidth="1.5" />
    </g>
  </>
);
export const robots = [
  <svg className="robot-svg" viewBox="0 0 52 66" fill="none">
    <ellipse cx="26" cy="60" rx="14" ry="4.8" fill="rgba(0,0,0,0.68)" />
    <g className="bot-rig">
      <rect
        className="bot-leg-l"
        x="18"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />
      <rect
        className="bot-leg-r"
        x="28"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />

      <g className="bot-body">
        <path
          d="M16 14L26 6L36 14L33 19H19L16 14Z"
          fill="#f5f5f5"
          stroke="#ffb454"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <circle cx="26" cy="12.5" r="2.3" fill="#f97316" />

        <rect
          x="16"
          y="37"
          width="20"
          height="17"
          rx="7"
          fill="#1b1e25"
          stroke="#0c0d10"
          strokeWidth="1.8"
        />
        <rect
          x="18.5"
          y="39.5"
          width="15"
          height="11"
          rx="4.5"
          fill="#2c303b"
        />
        <path d="M26 42L29 45.5L26 49L23 45.5Z" fill="#c4acff" />

        <rect
          className="bot-arm-l"
          x="10.5"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#c4acff"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />
        <rect
          className="bot-arm-r"
          x="36"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#c4acff"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />

        <rect x="9" y="14.5" width="34" height="25" rx="10" fill="#101116" />
        <rect x="11" y="16" width="30" height="22" rx="8.5" fill="#eee9ff" />

        <rect
          x="14"
          y="19.5"
          width="24"
          height="15.5"
          rx="6"
          fill="#11141c"
          stroke="#c4acff"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M16.5 23Q18 20.6 22.5 20.6H32L17 27Z"
          fill="rgba(255,255,255,0.16)"
        />

        <rect
          x="18.6"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <rect
          x="29.2"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <path
          d="M23.5 32Q26 34 28.5 32"
          fill="none"
          stroke="#ffe3a3"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <rect
          x="7.5"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
        <rect
          x="41.1"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
      </g>
    </g>
    {effects}
  </svg>,
  <svg className="robot-svg" viewBox="0 0 52 66" fill="none">
    <ellipse cx="26" cy="60" rx="14" ry="4.8" fill="rgba(0,0,0,0.68)" />
    <g className="bot-rig">
      <rect
        className="bot-leg-l"
        x="18"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />
      <rect
        className="bot-leg-r"
        x="28"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />

      <g className="bot-body">
        <path
          d="M20 15L17 8.5M32 15L35 8.5"
          stroke="#101116"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx="17" cy="8" r="2.6" fill="#38bdf8" />
        <circle cx="35" cy="8" r="2.6" fill="#ffb454" />

        <rect
          x="16"
          y="37"
          width="20"
          height="17"
          rx="7"
          fill="#1b1e25"
          stroke="#0c0d10"
          strokeWidth="1.8"
        />
        <rect
          x="18.5"
          y="39.5"
          width="15"
          height="11"
          rx="4.5"
          fill="#2c303b"
        />
        <rect x="21.5" y="43.5" width="9" height="4" rx="2" fill="#f97316" />

        <rect
          className="bot-arm-l"
          x="10.5"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#38bdf8"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />
        <rect
          className="bot-arm-r"
          x="36"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#38bdf8"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />

        <rect x="9" y="14.5" width="34" height="25" rx="12" fill="#101116" />
        <rect x="11" y="16" width="30" height="22" rx="10.5" fill="#38bdf8" />

        <rect
          x="14"
          y="19.5"
          width="24"
          height="15.5"
          rx="6"
          fill="#11141c"
          stroke="#38bdf8"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M16.5 23Q18 20.6 22.5 20.6H32L17 27Z"
          fill="rgba(255,255,255,0.16)"
        />

        <rect
          x="18.6"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <rect
          x="29.2"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <path
          d="M23.5 32Q26 34 28.5 32"
          fill="none"
          stroke="#ffe3a3"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <rect
          x="7.5"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
        <rect
          x="41.1"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
      </g>
    </g>
    {effects}
  </svg>,
  <svg className="robot-svg" viewBox="0 0 52 66" fill="none">
    <ellipse cx="26" cy="60" rx="14" ry="4.8" fill="rgba(0,0,0,0.68)" />
    <g className="bot-rig">
      <rect
        className="bot-leg-l"
        x="18"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />
      <rect
        className="bot-leg-r"
        x="28"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />

      <g className="bot-body">
        <rect
          x="20"
          y="10"
          width="12"
          height="5"
          rx="2"
          fill="#2b2f3a"
          stroke="#101116"
          strokeWidth="1.5"
        />
        <rect x="23" y="11.5" width="6" height="2" rx="1" fill="#f97316" />

        <rect
          x="16"
          y="37"
          width="20"
          height="17"
          rx="7"
          fill="#1b1e25"
          stroke="#0c0d10"
          strokeWidth="1.8"
        />
        <rect
          x="18.5"
          y="39.5"
          width="15"
          height="11"
          rx="4.5"
          fill="#2c303b"
        />
        <rect x="21.5" y="43.5" width="9" height="4" rx="2" fill="#6ff2c2" />

        <rect
          className="bot-arm-l"
          x="10.5"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#f97316"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />
        <rect
          className="bot-arm-r"
          x="36"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#f97316"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />

        <rect x="9" y="14.5" width="34" height="25" rx="6" fill="#101116" />
        <rect x="11" y="16" width="30" height="22" rx="4.5" fill="#f97316" />

        <rect
          x="14"
          y="19.5"
          width="24"
          height="15.5"
          rx="6"
          fill="#11141c"
          stroke="#6ff2c2"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M16.5 23Q18 20.6 22.5 20.6H32L17 27Z"
          fill="rgba(255,255,255,0.16)"
        />

        <rect
          x="18.6"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#98ffd8"
        />
        <rect
          x="29.2"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#98ffd8"
        />
        <path
          d="M23.5 32Q26 34 28.5 32"
          fill="none"
          stroke="#98ffd8"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <rect
          x="7.5"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
        <rect
          x="41.1"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
      </g>
    </g>
    {effects}
  </svg>,
  <svg className="robot-svg" viewBox="0 0 52 66" fill="none">
    <ellipse cx="26" cy="60" rx="14" ry="4.8" fill="rgba(0,0,0,0.68)" />
    <g className="bot-rig">
      <rect
        className="bot-leg-l"
        x="18"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />
      <rect
        className="bot-leg-r"
        x="28"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />

      <g className="bot-body">
        <path
          d="M14 18L11 9L20 14Z"
          fill="#22d3ee"
          stroke="#101116"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M38 18L41 9L32 14Z"
          fill="#22d3ee"
          stroke="#101116"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />

        <rect
          x="16"
          y="37"
          width="20"
          height="17"
          rx="7"
          fill="#1b1e25"
          stroke="#0c0d10"
          strokeWidth="1.8"
        />
        <rect
          x="18.5"
          y="39.5"
          width="15"
          height="11"
          rx="4.5"
          fill="#2c303b"
        />
        <rect x="21.5" y="43.5" width="9" height="4" rx="2" fill="#f97316" />

        <rect
          className="bot-arm-l"
          x="10.5"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#22d3ee"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />
        <rect
          className="bot-arm-r"
          x="36"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#22d3ee"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />

        <rect x="9" y="14.5" width="34" height="25" rx="10" fill="#101116" />
        <rect x="11" y="16" width="30" height="22" rx="8.5" fill="#22d3ee" />

        <rect
          x="14"
          y="19.5"
          width="24"
          height="15.5"
          rx="6"
          fill="#11141c"
          stroke="#38bdf8"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M16.5 23Q18 20.6 22.5 20.6H32L17 27Z"
          fill="rgba(255,255,255,0.16)"
        />

        <rect
          x="18.6"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <rect
          x="29.2"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <path
          d="M23.5 32Q26 34 28.5 32"
          fill="none"
          stroke="#ffe3a3"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <rect
          x="7.5"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
        <rect
          x="41.1"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
      </g>
    </g>
    {effects}
  </svg>,
  <svg className="robot-svg" viewBox="0 0 52 66" fill="none">
    <ellipse cx="26" cy="60" rx="14" ry="4.8" fill="rgba(0,0,0,0.68)" />
    <g className="bot-rig">
      <rect
        className="bot-leg-l"
        x="18"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />
      <rect
        className="bot-leg-r"
        x="28"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />

      <g className="bot-body">
        <path
          d="M20 15L17 8.5M32 15L35 8.5"
          stroke="#101116"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx="17" cy="8" r="2.6" fill="#ffb454" />
        <circle cx="35" cy="8" r="2.6" fill="#6ff2c2" />

        <rect
          x="16"
          y="37"
          width="20"
          height="17"
          rx="7"
          fill="#1b1e25"
          stroke="#0c0d10"
          strokeWidth="1.8"
        />
        <rect
          x="18.5"
          y="39.5"
          width="15"
          height="11"
          rx="4.5"
          fill="#2c303b"
        />
        <rect x="21.5" y="43.5" width="9" height="4" rx="2" fill="#6ff2c2" />

        <rect
          className="bot-arm-l"
          x="10.5"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#ffb454"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />
        <rect
          className="bot-arm-r"
          x="36"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#ffb454"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />

        <rect x="9" y="14.5" width="34" height="25" rx="10" fill="#101116" />
        <rect x="11" y="16" width="30" height="22" rx="8.5" fill="#ffb454" />

        <rect
          x="14"
          y="19.5"
          width="24"
          height="15.5"
          rx="6"
          fill="#11141c"
          stroke="#6ff2c2"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M16.5 23Q18 20.6 22.5 20.6H32L17 27Z"
          fill="rgba(255,255,255,0.16)"
        />

        <rect
          x="18.6"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#98ffd8"
        />
        <rect
          x="29.2"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#98ffd8"
        />
        <path
          d="M23.5 32Q26 34 28.5 32"
          fill="none"
          stroke="#98ffd8"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <rect
          x="7.5"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
        <rect
          x="41.1"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
      </g>
    </g>
    {effects}
  </svg>,
  <svg className="robot-svg" viewBox="0 0 52 66" fill="none">
    <ellipse cx="26" cy="60" rx="14" ry="4.8" fill="rgba(0,0,0,0.68)" />
    <g className="bot-rig">
      <rect
        className="bot-leg-l"
        x="18"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />
      <rect
        className="bot-leg-r"
        x="28"
        y="51"
        width="6"
        height="8"
        rx="3"
        fill="#2c303c"
        stroke="#0d0e12"
        strokeWidth="1.5"
      />

      <g className="bot-body">
        <line
          x1="26"
          y1="15"
          x2="26"
          y2="8"
          stroke="#101116"
          strokeWidth="2.6"
        />
        <path
          d="M19 8Q26 3 33 8"
          fill="none"
          stroke="#60a5fa"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx="26" cy="6" r="2.2" fill="#38bdf8" />

        <rect
          x="16"
          y="37"
          width="20"
          height="17"
          rx="7"
          fill="#1b1e25"
          stroke="#0c0d10"
          strokeWidth="1.8"
        />
        <rect
          x="18.5"
          y="39.5"
          width="15"
          height="11"
          rx="4.5"
          fill="#2c303b"
        />
        <rect x="21.5" y="43.5" width="9" height="4" rx="2" fill="#f97316" />

        <rect
          className="bot-arm-l"
          x="10.5"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#60a5fa"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />
        <rect
          className="bot-arm-r"
          x="36"
          y="39.5"
          width="5.5"
          height="10.5"
          rx="2.7"
          fill="#60a5fa"
          stroke="#0d0e12"
          strokeWidth="1.2"
        />

        <rect x="9" y="14.5" width="34" height="25" rx="10" fill="#101116" />
        <rect x="11" y="16" width="30" height="22" rx="8.5" fill="#60a5fa" />

        <rect
          x="14"
          y="19.5"
          width="24"
          height="15.5"
          rx="6"
          fill="#11141c"
          stroke="#38bdf8"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M16.5 23Q18 20.6 22.5 20.6H32L17 27Z"
          fill="rgba(255,255,255,0.16)"
        />

        <rect
          x="18.6"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <rect
          x="29.2"
          className="bot-eye"
          y="24.6"
          width="4.2"
          height="6.4"
          rx="2.1"
          fill="#ffe3a3"
        />
        <path
          d="M23.5 32Q26 34 28.5 32"
          fill="none"
          stroke="#ffe3a3"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <rect
          x="7.5"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
        <rect
          x="41.1"
          y="22.5"
          width="3.4"
          height="8.5"
          rx="1.6"
          fill="#ffb454"
        />
      </g>
    </g>
    {effects}
  </svg>,
];
