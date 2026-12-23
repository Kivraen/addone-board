Pod::Spec.new do |s|
  s.name = 'AddOneBoard'
  s.version = '1.0.0'
  s.summary = 'Live AddOne enclosure and LED renderer'
  s.author = 'AddOne'
  s.homepage = 'https://github.com/Kivraen/addone-board'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '15.1'
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.resources = %w[Board.metal.txt Exterior.bin Chalk.png Charcoal.png Stage.png Bounce.png Daylight.png].map { |file| "Optics/#{file}" }
  s.frameworks = 'MetalKit', 'CoreMotion'
  s.swift_version = '5.9'
end
