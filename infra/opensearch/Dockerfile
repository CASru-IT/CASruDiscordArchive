FROM opensearchproject/opensearch:3.3.2
# Keep k-NN alongside Kuromoji without loading the other bundled plugins.
RUN for p in plugins/*; do [ "$p" = plugins/opensearch-knn ] || rm -rf "$p"; done \
    && /usr/share/opensearch/bin/opensearch-plugin install --batch analysis-kuromoji
