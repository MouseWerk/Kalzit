`idp-rsa-2048.pk8.b64` is a throwaway RSA-2048 key (base64 DER, PKCS#8) and
`idp-rsa-2048.cert.b64` its self-signed certificate (base64 DER, CN idp.partnerportal.example,
valid until 2126), made with OpenSSL for the SAML tests only (`tests/saml.rs`) and never used
anywhere else. The simulated provider signs with them to check RSA-SHA256 signatures.
