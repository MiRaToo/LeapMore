# Build a UI test scheme only in a new temporary copy of the synced iOS project.
require 'fileutils'
require 'xcodeproj'

root = File.expand_path('../..', __dir__)
dest = File.realpath(ARGV.fetch(0))
raise 'Use a new empty temporary directory' unless Dir.empty?(dest)
FileUtils.mkdir_p(File.join(dest, 'ios'))
FileUtils.cp_r(File.join(root, 'ios', 'App'), File.join(dest, 'ios'))
FileUtils.cp(Dir.glob(File.join(root, 'ios', '*.xcconfig')), File.join(dest, 'ios'))
File.symlink(File.join(root, 'node_modules'), File.join(dest, 'node_modules'))
dir = File.join(dest, 'ios', 'App')
# The simulator and test HA share loopback. Keep the full address validation
# and network stack in the app. Only this temporary copy substitutes the
# destination of the synthetic IP after validation. Do not bind any LAN port.
if ARGV[1] == '--lan'
  file = File.join(dir, 'App', 'BackendTransport.swift')
  source = File.read(file)
  line = 'let url = URL(string: base + "/api/leapmotor/lan/v1")'
  raise 'Missing local transport' unless source.scan(line).size == 1
  File.write(file, source.sub(line, 'base == "http://192.168.8.25:18123", let url = URL(string: "http://127.0.0.1:18123/api/leapmotor/lan/v1")'))
  File.write(File.join(dest, '.lan-loopback-only'), 'temporary iOS UI fixture')
end
project = Xcodeproj::Project.open(File.join(dir, 'App.xcodeproj'))
app = project.targets.find { |target| target.name == 'App' }
raise 'Missing App target' unless app
suffix = ARGV[2]
if suffix
  raise 'Use an isolated LAN simulator build' unless ARGV[1] == '--lan' && suffix.match?(/\Aqa[a-f0-9]{12}\z/)
  # Keep test keychain items, group storage and URL schemes out of the existing installation.
  project.targets.each do |target|
    target.build_configurations.each do |config|
      original = config.build_settings.fetch('PRODUCT_BUNDLE_IDENTIFIER')
      raise 'Check simulator target identity' unless ['com.leapmore.app', 'com.leapmore.app.widget'].include?(original)
      config.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = original.sub('com.leapmore.app', "com.leapmore.app.#{suffix}")
    end
  end
  Dir.glob(File.join(dir, '{App,LeapWidget}', '**', '*.{swift,entitlements,plist}')).each do |path|
    next if path.include?('/public/')
    source = File.read(path)
    update = source.gsub('com.leapmore.app', "com.leapmore.app.#{suffix}").gsub('>LeapMore<', '>LeapMore QA<')
    File.write(path, update) unless update == source
  end
end
ui = project.new_target(:ui_test_bundle, 'BackendUITests', :ios, '17.0')
ui.add_dependency(app)
ui.build_configurations.each do |config|
  config.build_settings.merge!('GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0',
    'PRODUCT_NAME' => 'BackendUITests', 'PRODUCT_BUNDLE_IDENTIFIER' => 'com.leapmore.uitests', 'SUPPORTED_PLATFORMS' => 'iphonesimulator',
    'TEST_TARGET_NAME' => app.name, 'TARGETED_DEVICE_FAMILY' => '1')
  if suffix
    config.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "com.leapmore.uitests.#{suffix}"
    config.build_settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = '$(inherited) LEAPMORE_SIMULATOR_ACCESS'
  end
end
FileUtils.cp(File.join(__dir__, 'Pairing.swift'), dir)
ui.source_build_phase.add_file_reference(project.new_file('Pairing.swift'), true)
project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, ui, launch_target: true)
scheme.save_as(project.path, 'BackendUITests')
