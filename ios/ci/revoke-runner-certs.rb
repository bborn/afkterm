# Revokes the Apple Development certificate this GitHub runner created while
# signing. Automatic signing makes a new one on every fresh runner and the
# runner is thrown away afterwards, so without this they pile up until Apple's
# limit stops every build (on this team, InfluenceKit's too).
#
# Only certificates whose private key is in this runner's keychain are touched,
# so a build running at the same time elsewhere keeps its own.
#
#   ruby ci/revoke-runner-certs.rb <key id> <issuer id> <path to .p8>
require "openssl"
require "spaceship"

key_id, issuer_id, key_path = ARGV
mine = `security find-certificate -a -c "Apple Development" -p`
  .scan(/-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----/m)
  .map { |pem| OpenSSL::X509::Certificate.new(pem).serial.to_s(16).upcase.sub(/\A0+/, "") }
if mine.empty?
  puts "No Apple Development certificate on this runner."
  exit 0
end

Spaceship::ConnectAPI.token = Spaceship::ConnectAPI::Token.create(key_id: key_id, issuer_id: issuer_id, filepath: key_path)
Spaceship::ConnectAPI::Certificate.all.each do |cert|
  next unless %w[DEVELOPMENT IOS_DEVELOPMENT].include?(cert.certificate_type)
  next unless mine.include?(cert.serial_number.to_s.upcase.sub(/\A0+/, ""))
  cert.delete!
  puts "Revoked #{cert.display_name} (#{cert.serial_number}), created on this runner."
end
