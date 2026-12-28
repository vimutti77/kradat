#!/bin/sh
# Makes the files with keys that the tests use, with OpenSSL 3 or later. Nobody trusts their
# certificates. The password of all of them is "secret", except where it says something else.
set -e
cd "$(dirname "$0")"
tmp=./tmp
mkdir "$tmp"
# Git Bash on Windows takes names in certificates for paths otherwise
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL="*"

printf secret >"$tmp/secret"
printf 'รหัส-123' >"$tmp/thai"
echo >"$tmp/empty"
printf 'keyUsage=critical,digitalSignature,nonRepudiation\n' >"$tmp/person"

openssl req -x509 -newkey rsa:2048 -noenc -keyout "$tmp/ca.key" -out "$tmp/ca.crt" \
  -days 36500 -subj "/O=kradat/CN=kradat Test CA" -addext "keyUsage=critical,keyCertSign,cRLSign"

# certificate <name> <common name> <options for the key...>
certificate() {
  name=$1 subject=$2
  shift 2
  openssl genpkey "$@" -out "$tmp/$name.key"
  openssl req -new -utf8 -key "$tmp/$name.key" -subj "/O=Example/CN=$subject" -out "$tmp/$name.csr"
  openssl x509 -req -in "$tmp/$name.csr" -CA "$tmp/ca.crt" -CAkey "$tmp/ca.key" -days 36500 \
    -extfile "$tmp/person" -out "$tmp/$name.crt"
}

# p12 <file> <name> <password> <options...>
p12() {
  file=$1 name=$2 password=$3
  shift 3
  openssl pkcs12 -export -inkey "$tmp/$name.key" -in "$tmp/$name.crt" -certfile "$tmp/ca.crt" \
    -passout "file:$tmp/$password" -out "$file" "$@"
}

certificate rsa "มะลิ ใจดี" -algorithm RSA -pkeyopt rsa_keygen_bits:2048
certificate p256 "Somchai" -algorithm EC -pkeyopt ec_paramgen_curve:P-256
certificate p384 "Somying" -algorithm EC -pkeyopt ec_paramgen_curve:P-384
certificate p521 "Somsak" -algorithm EC -pkeyopt ec_paramgen_curve:P-521
certificate ed25519 "Suda" -algorithm ED25519

p12 rsa.p12 rsa secret
# As Windows does it, with a password that is not only ASCII
p12 rsa-windows.p12 rsa thai -legacy
p12 p256-3des.p12 p256 secret -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha384
p12 p384-aes128.p12 p384 secret -keypbe AES-128-CBC -certpbe NONE -macalg sha512
p12 p521-3des-pbes2.p12 p521 secret -keypbe des-ede3-cbc -certpbe des-ede3-cbc -nomac
p12 ed25519-empty.p12 ed25519 empty -legacy

cp "$tmp/ca.crt" ca.pem
rm -r "$tmp"
