FROM opensearchproject/opensearch:3.3.2
# Loading the bundled plugins takes most of the startup time, and the archive uses none of them.
RUN rm -rf /usr/share/opensearch/plugins/* \
    && /usr/share/opensearch/bin/opensearch-plugin install --batch analysis-kuromoji
