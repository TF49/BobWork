// Bob Work Tailwind 预设（标准版）。用法：presets: [require('./tailwind.preset.cjs')]
module.exports = {
  theme: {
    extend: {
      colors: {
        bob: {"50":"#EEF4FF","100":"#DCE7FF","200":"#BCD2FF","300":"#8DB4FF","400":"#5A92FF","500":"#3478F6","600":"#1D63F0","700":"#154FCC","800":"#1340A3","900":"#12357F","950":"#0B1F4D"},
        cursor: {"100":"#D9F7FF","300":"#8EEBFF","400":"#63DDFF","500":"#34C4FF","600":"#0EA5E0","700":"#0A7FB0"},
        ink: '#0F1115',
      },
      fontFamily: {
        brand: ["Montserrat","-apple-system","BlinkMacSystemFont","Segoe UI","PingFang SC","Microsoft YaHei","sans-serif"],
        mono: ["SF Mono","JetBrains Mono","Fira Code","Consolas","Menlo","PingFang SC","Microsoft YaHei","monospace"],
      },
      borderRadius: {"bw-xs":"4px","bw-sm":"8px","bw-md":"12px","bw-lg":"16px","bw-xl":"20px","bw-panel":"28px","bw-pill":"999px"},
      backgroundImage: { 'bw-tile': 'linear-gradient(135deg, #4FA0FF 0%, #1D63F0 50%, #0B34B4 100%)' },
    },
  },
}
