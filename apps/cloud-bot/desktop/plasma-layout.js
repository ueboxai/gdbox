/* global desktops, panels */
// Plasma runs this update once for each user after initializing the default layout.
for (var desktop of desktops()) {
  desktop.wallpaperPlugin = 'org.kde.image'
  desktop.currentConfigGroup = ['Wallpaper', 'org.kde.image', 'General']
  desktop.writeConfig('Image', 'file:///opt/gdbox/appearance/wallpaper.png')
}
for (var panel of panels()) {
  panel.height = 52
  panel.alignment = 'center'
  panel.minimumLength = 640
  panel.maximumLength = 640
  panel.length = 640
  panel.floating = true
  for (var item of panel.widgets()) {
    item.currentConfigGroup = ['General']
    if (item.type === 'org.kde.plasma.icontasks') {
      item.writeConfig('launchers', [
        'applications:org.kde.dolphin.desktop',
        'applications:org.kde.konsole.desktop',
        'applications:firefox-esr.desktop'
      ])
    }
    if (item.type === 'org.kde.plasma.kickoff') {
      item.writeConfig('icon', '/opt/gdbox/appearance/gdbox.png')
    }
  }
}
